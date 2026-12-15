import type { ProviderToolCall } from "../provider.js";
import { changesSomething } from "./planner-policy.js";

/**
 * Несколько вызовов инструментов из одного хода модели.
 *
 * DeepSeek-V4.1-Flash-1214 умеет просить несколько инструментов за один ход. Разбор потока
 * принимает их давно, но исполнялись они строго по одному: шаг ждал каждый инструмент, хотя
 * модель уже решила, что ей нужны все сразу. Здесь чтения одного шага запускаются вместе, а
 * порядок вызовов сохраняется — результат каждого инструмента встаёт в историю на своё место.
 *
 * Параллельно идут только чтения. Всё, что меняет проект, спрашивает человека, ведёт план,
 * управляет браузером или запускает тяжёлую проверку, остаётся последовательным: у этих вызовов
 * важен порядок, и два таких вызова одновременно — это гонка, а не скорость.
 */

/** Сколько чтений запускаем одновременно. Песочница одна, и десять процессов ей не помогают. */
export const MAX_PARALLEL_TOOLS = 3;

/**
 * Вызовы, которые никогда не идут одновременно с другими, даже если ничего не меняют:
 * они показывают человеку окно, пишут план, двигают браузер или запускают сборку.
 */
const NEVER_PARALLEL = new Set([
  "question.ask",
  "plan.update",
  "plan.milestones",
  "note.remember",
  "verification.waive",
  "browser.scenario",
  "browser.runtime",
  "browser.screenshot",
  "browser.perf",
  "browser.inspect",
  "terminal.start",
  "agent.delegate",
  "agent.scout",
  "project.verify",
  "project.check",
  "project.test",
  "image.generate",
  "video.generate",
  "deploy.plan",
]);

/** Можно ли запускать этот вызов вместе с другими из того же шага. */
export function canRunInParallel(call: ProviderToolCall): boolean {
  if (NEVER_PARALLEL.has(call.name)) return false;
  // Классификация чтения уже есть в одном месте — у планировщика. Второй список разошёлся бы
  // с ней на первом же новом инструменте.
  return !changesSomething(call.name, call.arguments);
}

/**
 * Чтения шага, которым есть смысл идти вместе. Один вызов — не параллельность: лишняя обвязка
 * только запутала бы порядок событий.
 */
export function parallelCalls(calls: readonly ProviderToolCall[]): ProviderToolCall[] {
  const safe = calls.filter(canRunInParallel);
  return safe.length > 1 ? safe : [];
}

/** Ограничитель одновременных задач: лишние ждут своей очереди, а не стартуют все сразу. */
export function concurrencyGate(limit: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

/** Запущенные заранее вызовы шага: `get` отдаёт уже начатую работу, а не новую. */
export type ToolBatch = {
  /** Промис вызова, если он пошёл параллельно; `undefined` — исполнять как обычно, по порядку. */
  get(call: ProviderToolCall): Promise<unknown> | undefined;
  /** Сколько вызовов запущено вместе (для лога). */
  size: number;
};

const EMPTY_BATCH: ToolBatch = { get: () => undefined, size: 0 };

/**
 * Запустить чтения шага сразу, не дожидаясь, пока цикл дойдёт до них.
 *
 * `blocked` — в шаге есть вопрос человеку: тогда остальные вызовы пропускаются, и начинать их
 * раньше решения цикла нельзя.
 */
export function startParallelBatch(
  calls: readonly ProviderToolCall[],
  run: (call: ProviderToolCall) => Promise<unknown>,
  options: { blocked?: boolean } = {},
): ToolBatch {
  if (options.blocked) return EMPTY_BATCH;
  const chosen = parallelCalls(calls);
  if (!chosen.length) return EMPTY_BATCH;
  const started = new Map<ProviderToolCall, Promise<unknown>>();
  const gate = concurrencyGate(MAX_PARALLEL_TOOLS);
  for (const call of chosen) {
    const promise = gate(() => run(call));
    // Шаг может прерваться раньше, чем очередь дойдёт до этого вызова. Без этой ветки отказ
    // остался бы необработанным и уронил бы процесс.
    promise.catch(() => {});
    started.set(call, promise);
  }
  return { get: call => started.get(call), size: started.size };
}
