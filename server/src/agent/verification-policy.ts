/**
 * Сколько раз запуску можно сказать, что проверка не прошла, прежде чем его остановить.
 *
 * Неудача автоматической проверки сюда не входит: она случается в том же шаге, что и правка, до
 * того как модель увидела диагностику, и в проекте, который ещё собирают, сборка падает до тех
 * пор, пока не появится последний файл (`tsc` до `npm install`, затем `Cannot find module './App'`).
 * Счёт этих падений заканчивал обычный запуск на третьем файле — на этом падал каркас лендинга.
 * Считается другое: шаг, который попытался завершить задачу при непройденной проверке.
 */
export const MAX_VERIFICATION_ATTEMPTS = 3;

/**
 * Предел времени сборочной команды внутри проверки.
 *
 * У `terminal.exec` по умолчанию 120 с: этого хватает одному пакету и не хватает
 * монорепозиторию (`build:server` + `tsc -b` + `vite build`), и таймаут приходил обычным
 * ненулевым кодом. Проверка записывала «сборка: ошибка», а агент искал дефект, которого нет.
 * Своя граница у проверки снимает этот класс ложных падений; верхний предел `terminal.exec`
 * (30 минут) и лимит слота контейнера остаются как есть.
 */
export const VERIFICATION_BUILD_TIMEOUT_MS = 10 * 60_000;

/**
 * Нижняя граница между автоматическими проверками одного запуска.
 *
 * Один круг проверки — это установка, сборка, тесты, предпросмотр и HTTP. Сборка (`npm run build`)
 * в нём самая дорогая часть, а правка пяти файлов подряд давала пять кругов за несколько минут.
 * Правки внутри границы собираются в одну проверку: она идёт на ближайшем шаге без правок или
 * перед финальным ответом. Пять минут вместо прежних 90 секунд дают втрое меньше сборок за
 * запуск и не пропускают проверку перед ответом.
 */
export const AUTO_VERIFY_MIN_INTERVAL_MS = 5 * 60_000;

/**
 * Граница из окружения: на слабой машине или при долгой сборке её можно поднять, чтобы круг шёл
 * ещё реже. Слишком малую границу не берём — это вернуло бы сборку на каждую правку.
 */
export function autoVerifyInterval(env: Record<string, string | undefined> = process.env) {
  const raw = Number(env.AGENT_AUTO_VERIFY_INTERVAL_MS);
  if (!Number.isFinite(raw) || raw <= 0) return AUTO_VERIFY_MIN_INTERVAL_MS;
  return Math.min(60 * 60_000, Math.max(30_000, Math.round(raw)));
}

/**
 * Пора ли запускать автоматическую проверку. Первая правка запуска — всегда (`lastAt` = 0),
 * дальше — только когда с прошлой проверки прошла граница.
 */
export function autoVerifyDue(now: number, lastAt: number, interval = AUTO_VERIFY_MIN_INTERVAL_MS) {
  if (!Number.isFinite(now)) return true;
  if (!Number.isFinite(lastAt) || lastAt <= 0) return true;
  if (!Number.isFinite(interval) || interval <= 0) return true;
  return now - lastAt >= interval;
}

/** Откуда пришёл отказ проверки: автопроверка после правки, вызов модели или попытка завершить. */
export type VerificationFailureSource = "auto" | "tool" | "finish";

/**
 * The new count of consecutive failures. An automatic failure keeps the count: the model has not
 * had its turn to fix anything yet, and scaffolding a project is a series of builds that cannot
 * succeed. A failed explicit check and an attempt to finish are the model's own claims, so they
 * do count — for browser QA the same rule applies.
 */
export function countVerificationFailure(current: number, source: VerificationFailureSource) {
  return source === "auto" ? current : current + 1;
}

/**
 * Сколько раз запуск просит модель подтвердить работу, которую проверка не пропустила.
 *
 * Одна пересправка. Дальше ответ уже написан и принадлежит пользователю: повторять требование
 * бессмысленно (модели нечего исправить или она не может), а прежний предел в три круга заканчивал
 * запуск ошибкой `run.failed`, в которой написанный ответ терялся целиком. Причина непроверенной
 * работы при этом уходит в пометку рядом с ответом, а не в логи.
 */
export const MAX_VERIFICATION_NUDGES = 1;

/** Что делать с ответом, который модель дала при непройденной проверке. */
export type FinishGateDecision = "nudge" | "finish-unverified";

/**
 * Решение по счётчику неудач «модель объявила задачу готовой»: один раз просим исправить, затем
 * отдаём ответ с пометкой. Отдельная функция, чтобы поведение гейта проверялось тестом, а не
 * только чтением ветки рантайма.
 */
export function finishGateDecision(countAfterCounting: number): FinishGateDecision {
  return countAfterCounting > MAX_VERIFICATION_NUDGES ? "finish-unverified" : "nudge";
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

/**
 * Сборка в автоматической проверке — только когда проект её объявил. У статической страницы без
 * `package.json` шага сборки нет, а `npm run build` в ней падает с `ENOENT …/package.json`: это
 * свойство проекта, а не дефект, и раньше такая проверка считалась проваленной всегда.
 */
export function verificationBuildCommand(buildScript: string) {
  return buildScript.trim() ? "npm run build" : "";
}

export type CommandResultLike = { ok?: unknown; exitCode?: unknown; signal?: unknown };

export function commandSucceeded(output: unknown): boolean {
  if (typeof output !== "object" || output === null) return false;
  const result = output as CommandResultLike;
  return result.ok === true && result.exitCode === 0 && result.signal == null;
}

/**
 * A project without tests must not fail verification. `project.test` returns
 * `status:"not_configured"` before running anything; that is a skip, not a red build.
 */
export type TestVerificationOutcome = "passed" | "skipped" | "failed";

export function testVerificationOutcome(output: unknown): TestVerificationOutcome {
  if (typeof output !== "object" || output === null) return "failed";
  const value = output as { status?: unknown };
  if (value.status === "not_configured") return "skipped";
  return commandSucceeded(output) ? "passed" : "failed";
}

/**
 * Derive a safe smoke-test route from a changed source file.
 * Files that cannot be mapped confidently to a page fall back to "/".
 */
export function routeFromMutation(name: string, args: Record<string, unknown>): string {
  if (name !== "fs.write" && name !== "fs.edit" && name !== "fs.rename" && name !== "fs.delete") return "/";
  const value = typeof args.path === "string" ? args.path : typeof args.to === "string" ? args.to : "";
  const normalized = value.replace(/^\.\//, "").replace(/\.(tsx?|jsx?|html?)$/i, "");

  const pagesMatch = normalized.match(/(?:^|\/)pages\/(.+)$/i);
  if (pagesMatch) {
    let page = pagesMatch[1];
    if (/^_(app|document)$/i.test(page)) return "/";
    page = page.replace(/\/index$/i, "");
    if (/^index$/i.test(page)) return "/";
    page = page.replace(/\[(\.\.\.)?\[?([^\]]+)\]?\]/g, "test");
    return page ? normalizeRoute("/" + page) : "/";
  }

  const appMatch = normalized.match(/(?:^|\/)app\/(.+)$/i);
  if (!appMatch) return "/";
  let page = appMatch[1];
  if (/^(page|layout|loading|error|not-found|template|default)$/i.test(page)) return "/";
  if (!/\/page$/i.test(page)) return "/";
  page = page.replace(/\/page$/i, "");
  page = page.replace(/\[(\.\.\.)?\[?([^\]]+)\]?\]/g, "test");
  return page ? normalizeRoute("/" + page) : "/";
}

function normalizeRoute(route: string): string {
  return route.replace(/\/+/g, "/").replace(/\/index$/i, "") || "/";
}

export function shouldRunBrowserRuntime(name: string, args: Record<string, unknown>): boolean {
  if (name === "fs.write" || name === "fs.edit" || name === "fs.rename" || name === "fs.delete") {
    const value = typeof args.path === "string" ? args.path : typeof args.to === "string" ? args.to : "";
    return /\.(tsx?|jsx?|html?|css|scss|vue|svelte)$/i.test(value) || /^(src|app|pages|components)\//i.test(value);
  }
  if (name === "terminal.exec") {
    const command = typeof args.command === "string" ? args.command : "";
    return /(^|\s)(npm\s+(run|install)|pnpm\s+(run|install)|yarn\s+(run|install)|vite|next|react|webpack|tsc)\b/i.test(command);
  }
  // Установка зависимостей меняет то, что увидит браузер, поэтому проверка runtime нужна и для
  // Python-пакетов: приложение на Python вполне может быть точкой входа предпросмотра.
  return name === "npm.install" || name === "pip.install";
}
