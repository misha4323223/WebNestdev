import type { AgentContext } from "../agent/types.js";
import { reportTitleFromText } from "./redact.js";
import { reportPlatformError, type PlatformErrorServiceInput } from "./service.js";
import type { PlatformErrorArea } from "./types.js";

/**
 * Автоматический сбор неожиданных сбоев инструментов платформы.
 *
 * Агент может не догадаться или забыть позвать platform.report. Поэтому необработанное
 * исключение платформенного инструмента и результат с явной внутренней ошибкой платформы
 * записываются в тот же канал сами. Это лучшего усилия побочный путь: ошибка записи не
 * меняет ответ инструмента и не бросается наружу.
 *
 * Сюда намеренно не попадают ошибки обычных инструментов вроде fs.edit или terminal.exec:
 * их исключения почти всегда означают неверный ввод модели или ошибку в коде пользователя,
 * а не поломку платформы. По той же причине нет preview.start (он бросает ошибку и при
 * ошибке сборки проекта), project.check и project.test: для них агент зовёт platform.report,
 * когда по доказательствам видит именно сбой платформы. Автосбор должен быть точным, а не
 * шумным: лучше пропустить спорный случай, чем прислать админу ошибку кода пользователя.
 */

const AUTO_CAPTURE_TOOLS = new Set([
  "preview.stop", "preview.status", "preview.logs",
  "browser.runtime", "browser.scenario", "browser.screenshot", "browser.perf",
  "hosting.status", "hosting.publish", "hosting.domain.add", "hosting.domain.check",
  "deploy.plan", "deploy.status", "deploy.check",
  "project.verify",
  "image.generate", "video.generate",
]);

const AREA_BY_PREFIX: Record<string, PlatformErrorArea> = {
  preview: "preview",
  browser: "browser",
  hosting: "hosting",
  deploy: "deploy",
  database: "database",
  image: "media",
  video: "media",
  agent: "agent",
  ui: "ui",
  fs: "files",
  git: "terminal",
  terminal: "terminal",
  npm: "terminal",
  pip: "terminal",
};

const AREA_BY_TOOL: Record<string, PlatformErrorArea> = {
  "project.verify": "build",
  "project.check": "build",
  "project.test": "build",
  "project.list_files": "files",
  "project.stat": "files",
  "project.assets": "files",
  "secrets.request": "integrations",
  "access.request": "integrations",
  "cloud.request": "integrations",
  "domain.request": "integrations",
  "service.env": "integrations",
  "yandex.request": "integrations",
  "database.env": "database",
  "database.client": "database",
};

/** Ошибки, которые означают неверные данные или обычное состояние, а не поломку платформы. */
const EXPECTED_TOOL_ERROR =
  /(?:не найден|not found|некорректн|неверн|недопустим|invalid\s+(?:input|argument|parameter|path|url|json|value)|access denied|forbidden|unauthorized|доступ запрещ|нет доступа|недостаточно\s+(?:кредит|средств|токенов|прав)|исчерпан|превышен\s+лимит|квота|quota|insufficient|отмен[её]н|aborted|cancelled|canceled|preview is not running|предпросмотр не запущен|unable to open preview|укажите\s+адрес|не\s+адрес\s+сайта|проверяются\s+только\s+http|слишком\s+много\s+перенаправлений|уже\s+\d+\s+картинок|должен\s+быть\s+относительным|нельзя\s+записать|писать\s+.*внутрь|нельзя\s+писать)/i;

const SKIPPED_ERROR_CODES = new Set([
  "ENOENT", "EISDIR", "ENOTDIR", "EEXIST", "ENOTEMPTY", "ENAMETOOLONG", "EINVAL",
  "ERR_INVALID_ARG_TYPE", "ERR_INVALID_ARG_VALUE", "ERR_INVALID_URL",
  "ABORT_ERR", "ERR_ABORTED", "ERR_CANCELED",
]);

const pending = new Set<Promise<void>>();

export function areaForTool(tool: string): PlatformErrorArea {
  const exact = AREA_BY_TOOL[tool];
  if (exact) return exact;
  const prefix = tool.split(".")[0] ?? "";
  return AREA_BY_PREFIX[prefix] ?? "other";
}

export function canAutoCaptureTool(tool: string): boolean {
  return tool !== "platform.report" && AUTO_CAPTURE_TOOLS.has(tool);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function errorCode(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const value = (error as { code?: unknown }).code;
  return typeof value === "string" ? value : "";
}

export function isUnexpectedToolError(error: unknown): boolean {
  if (error === null || error === undefined) return false;
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "ZodError" || error.name === "CanceledError") return false;
  }
  const code = errorCode(error);
  if (code && SKIPPED_ERROR_CODES.has(code)) return false;
  const message = errorMessage(error).trim();
  if (!message) return false;
  return !EXPECTED_TOOL_ERROR.test(message);
}

export type PlatformResultFailure = { code: string; message: string };

/**
 * Результат инструмента с явной пометкой внутренней ошибки платформы: `ok:false` и код
 * `internal_*`/`platform_*` либо `platformError:true`. Обычные `ok:false` (ошибка сборки
 * проекта, отказ доступа, неверный ввод) сюда не относятся.
 */
export function platformFailureFromResult(output: unknown): PlatformResultFailure | null {
  if (!output || typeof output !== "object" || Array.isArray(output)) return null;
  const value = output as Record<string, unknown>;
  // Успешный результат с похожим полем кодом ошибки не считается.
  if (value.ok === true) return null;
  const code = typeof value.code === "string"
    ? value.code
    : typeof value.errorCode === "string"
      ? value.errorCode
      : "";
  const marked = /^(?:internal|platform)(?:_|$)/i.test(code) || value.platformError === true;
  if (!marked) return null;
  const message = typeof value.error === "string" && value.error.trim()
    ? value.error
    : typeof value.message === "string" && value.message.trim()
      ? value.message
      : "Внутренняя ошибка инструмента";
  return { code: code || "platform_error", message };
}

function contextIds(context: AgentContext | undefined) {
  const request = context?.request;
  return {
    userId: request?.userId ?? "",
    actorId: request?.actorId ?? "",
    projectId: request?.projectId ?? "",
    conversationId: request?.conversationId ?? "",
    runId: context?.runId ?? "",
  };
}

function schedule(input: PlatformErrorServiceInput): void {
  const task = reportPlatformError(input)
    .then(() => undefined)
    .catch(() => undefined);
  pending.add(task);
  void task.finally(() => pending.delete(task));
}

/** Записывает неожиданное исключение платформенного инструмента. Никогда не бросает. */
export function captureToolException(tool: string, error: unknown, context?: AgentContext): boolean {
  try {
    if (!canAutoCaptureTool(tool)) return false;
    if (context?.signal?.aborted) return false;
    if (!isUnexpectedToolError(error)) return false;
    const area = areaForTool(tool);
    const code = errorCode(error);
    const message = errorMessage(error).trim().slice(0, 1800);
    const actual = [code ? code + ":" : "", message].filter(Boolean).join(" ");
    const summary = reportTitleFromText(tool + ": " + message, 200);
    schedule({
      source: "auto",
      area,
      tool,
      summary,
      expected: "Инструмент " + tool + " должен завершаться штатно при корректных входных данных.",
      actual,
      severity: "degraded",
      ...contextIds(context),
    });
    return true;
  } catch {
    return false;
  }
}

/** Записывает результат инструмента с явной внутренней ошибкой платформы. */
export function captureToolResultFailure(tool: string, output: unknown, context?: AgentContext): boolean {
  try {
    // Явная пометка внутренней ошибки платформы в результате — точный сигнал, поэтому её
    // принимаем от любого инструмента, кроме самого platform.report.
    if (tool === "platform.report") return false;
    const failure = platformFailureFromResult(output);
    if (!failure) return false;
    const area = areaForTool(tool);
    const message = failure.message.trim().slice(0, 1800);
    schedule({
      source: "auto",
      area,
      tool,
      summary: reportTitleFromText(tool + ": " + failure.code + " — " + message, 200),
      expected: "Инструмент " + tool + " не должен возвращать внутреннюю ошибку платформы.",
      actual: failure.code + ": " + message,
      severity: "degraded",
      ...contextIds(context),
    });
    return true;
  } catch {
    return false;
  }
}

/** Ждёт уже запущенные автоматические записи: нужно тестам и аккуратной остановке. */
export async function flushAutoPlatformErrors(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}
