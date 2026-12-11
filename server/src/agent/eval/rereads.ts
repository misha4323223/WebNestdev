/**
 * Повторные чтения в eval: сколько раз агент прочитал тот же файл снова и сколько таких чтений
 * случилось уже после среза истории.
 *
 * Зачем отдельно: обычный повтор чтения почти ничего не стоит — `read-cache` отдаёт файл из
 * памяти, и модель просто тратит шаг. Цену платит повтор **после среза**: `invalidateReadCache`
 * сбрасывает запись, и файл читается с диска заново, уже за счёт нового контекста. Поэтому метрика
 * делится на две части, а не считается одним числом.
 *
 * Модуль только считает по трассе `tool.started`; приговор задаче по-прежнему выносит адаптер.
 */

/** Инструменты, которые читают файл: их аргумент `path` и есть предмет повтора. */
const READ_TOOLS = new Set(["fs.read", "fs.outline", "fs.grep"]);

export type EvalReadCall = {
  tool: string;
  path: string;
  /** Шаг, на котором начался вызов: по нему видно, было ли чтение после среза. */
  step: number;
};

export type EvalReadSummary = {
  /** Всего чтений файлов за запуск. */
  reads: number;
  /** Из них повторные: тот же инструмент по тому же пути уже вызывался. */
  rereads: number;
  /** Повторные чтения после первого среза истории — та часть, которая стоит контекста. */
  rereadsAfterCut: number;
};

/** Путь из аргументов инструмента; для не-читающих инструментов — `null`. */
export function readPathOf(tool: string, input: unknown): string | null {
  if (!READ_TOOLS.has(tool) || typeof input !== "object" || input === null) return null;
  const value = (input as Record<string, unknown>).path;
  if (typeof value !== "string") return null;
  return value.replace(/^\.\//, "").trim() || null;
}

/**
 * `cutStep` — шаг, на котором впервые произошёл срез (`null`, если среза не было). Срез
 * выполняется перед моделью этого шага, поэтому чтение на этом же шаге уже считается «после
 * среза».
 */
export function summarizeReads(
  calls: readonly EvalReadCall[],
  cutStep: number | null,
): EvalReadSummary {
  const seen = new Set<string>();
  let reads = 0;
  let rereads = 0;
  let rereadsAfterCut = 0;
  for (const call of calls) {
    const path = call.path.trim();
    if (!path) continue;
    reads += 1;
    const key = call.tool + "\u0000" + path;
    const repeated = seen.has(key);
    if (!repeated) seen.add(key);
    if (repeated) {
      rereads += 1;
      if (cutStep !== null && call.step >= cutStep) rereadsAfterCut += 1;
    }
  }
  return { reads, rereads, rereadsAfterCut };
}
