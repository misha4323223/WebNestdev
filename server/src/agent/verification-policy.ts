/**
 * Правила проверки результата для запуска агента.
 *
 * Проверку ведёт сама модель: платформа не собирает, не тестирует и не поднимает предпросмотр
 * после каждой правки. У модели есть инструменты для этого — `project.check`, `project.test`,
 * `terminal.exec`, `preview.start`, `project.verify`, `browser.runtime`, `browser.scenario` — и
 * правило в системном промпте «сначала проверь, потом отвечай». Так же устроены другие агенты:
 * решение о проверке принадлежит агенту, а не серверу.
 *
 * Здесь остаётся только то, что нужно гейту ответа: сколько раз запуск напомнил модели о
 * непроверенной работе, и как понять, что вызванный инструмент действительно проверяет проект.
 */

/**
 * Сколько раз запуску можно сказать, что проверка не прошла, прежде чем его остановить.
 *
 * Считается только шаг, который попытался завершить задачу при непроверенной работе. Падения
 * самих инструментов сюда не входят: модель ещё не видела их диагностику и продолжает работать.
 */
export const MAX_VERIFICATION_ATTEMPTS = 3;

/** Сколько раз запуск переспрашивает модель перед ответом с пометкой «не проверено». */
export const MAX_VERIFICATION_NUDGES = 1;

/** Что делать с ответом, который модель дала при непроверенной работе. */
export type FinishGateDecision = "nudge" | "finish-unverified";

/**
 * Решение по счётчику «модель объявила задачу готовой без проверки»: один раз просим проверить,
 * затем отдаём ответ с честной пометкой. Ответ уже написан и принадлежит пользователю; прежний
 * предел в три круга заканчивал запуск ошибкой, в которой этот ответ терялся целиком.
 */
export function finishGateDecision(countAfterCounting: number): FinishGateDecision {
  return countAfterCounting > MAX_VERIFICATION_NUDGES ? "finish-unverified" : "nudge";
}

/** Сколько неудачных попыток завершить работу прибавилось после этого шага. */
export function countVerificationFailure(current: number) {
  return current + 1;
}

/**
 * Проверяет ли этот вызов проект.
 *
 * Нужно для пометки «работа не проверена»: если модель сама запустила типы, сборку, тесты,
 * HTTP-проверку или браузер, проверка закрыта. Установка пакетов, запуск предпросмотра и обычные
 * команды чтения проверкой не считаются — они ничего не доказывают о результате.
 */
export function isVerificationCheck(name: string, args: Record<string, unknown> = {}): boolean {
  if (
    name === "project.check" ||
    name === "project.test" ||
    name === "project.verify" ||
    name === "browser.runtime" ||
    name === "browser.scenario"
  ) return true;
  if (name !== "terminal.exec") return false;
  const command = typeof args.command === "string" ? args.command.trim() : "";
  if (!command) return false;
  return /(^|[\s;&|])(npm|pnpm|yarn|bun)\s+(run\s+)?(build|test|lint|typecheck|check)\b/i.test(command) ||
    /(^|[\s;&|])(tsc|vitest|jest|pytest|eslint|ruff)\b/i.test(command);
}

/**
 * Инструменты, которые меняют состояние платформы, но не код проекта. Проверка после них не
 * нужна: коммит, ключ, заявка на домен или запуск предпросмотра ничего не доказывают о странице
 * и не должны добавлять пометку «не проверено» к ответу.
 */
const NON_CONTENT_TOOLS = new Set([
  "git.add", "git.commit", "git.push",
  "secrets.request", "access.request", "deploy.plan", "cloud.request", "domain.request",
  "preview.start", "preview.stop",
  "project.check", "project.test", "project.verify",
  "browser.runtime", "browser.scenario", "browser.screenshot", "browser.perf",
]);

/** Открывает ли этот вызов пометку «изменения не проверены». */
export function opensVerificationPending(name: string, args: Record<string, unknown> = {}): boolean {
  if (NON_CONTENT_TOOLS.has(name)) return false;
  return !isVerificationCheck(name, args);
}

export type CommandResultLike = { ok?: unknown; exitCode?: unknown; signal?: unknown };

export function commandSucceeded(output: unknown): boolean {
  if (typeof output !== "object" || output === null) return false;
  const result = output as CommandResultLike;
  return result.ok === true && result.exitCode === 0 && result.signal == null;
}

/** Короткая причина последнего отказа — чтобы сообщение об остановке говорило, на чём именно. */
export function verificationFailureSummary(output: unknown) {
  if (typeof output !== "object" || output === null) return "";
  const value = output as Record<string, unknown>;
  // Test results carry the first assertion/error per failed test; that line is more useful than
  // the final summary line of a Jest/Vitest/pytest log.
  if (Array.isArray(value.failureDetails)) {
    for (const item of value.failureDetails) {
      if (typeof item !== "object" || item === null) continue;
      const detail = item as { name?: unknown; message?: unknown };
      if (typeof detail.message === "string" && detail.message.trim()) return clip(detail.message);
      if (typeof detail.name === "string" && detail.name.trim()) return clip("тест не прошёл: " + detail.name);
    }
  }
  const direct = [value.reason, value.error].find(item => typeof item === "string" && item.trim());
  if (typeof direct === "string") return clip(direct);
  for (const stream of [value.stderr, value.stdout]) {
    if (typeof stream !== "string") continue;
    const line = stream.split("\n").map(item => item.trim()).filter(Boolean).at(-1);
    if (line) return clip(line);
  }
  return "";
}

const MAX_SUMMARY_CHARS = 300;

function clip(text: string) {
  const value = text.replace(/\s+/g, " ").trim();
  return value.length > MAX_SUMMARY_CHARS ? value.slice(0, MAX_SUMMARY_CHARS - 1) + "…" : value;
}
