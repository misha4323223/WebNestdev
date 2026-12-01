import { QueueFullError, QueueTimeoutError, createLimiter, positiveInt, type LimiterStats, type Slot } from "../concurrency.js";
import { noteSandboxQueueFull, noteSandboxWaitTimedOut } from "./queue-counters.js";
import { accountPlanFor } from "../billing/store.js";
import { concurrentSandboxLimitFor } from "../account/resource-quota.js";
import { sandboxCgroupParent, sandboxMemoryMb } from "./config.js";
import { reserveSandboxMemory, sandboxMemoryStats, type SandboxMemoryReservation } from "./memory-budget.js";
import { createMemoryProbe, withMemoryProbe } from "./memory-measure.js";
import { describeSandboxMemoryMode } from "./memory-mode.js";

/**
 * How many sandbox command containers this host starts at the same time.
 *
 * The memory of an agent run belongs to its containers, not to the run: every command
 * (`terminal.exec`, `npm.install`, `git.*`, the preview build) starts a fresh
 * `docker run --rm --memory SANDBOX_MEMORY` container that lives seconds, while a run lives
 * minutes and spends most of them waiting for the model. Bounding the *run* therefore bounded
 * the wrong thing: one user held the whole host while doing nothing but waiting on tokens, and
 * everybody else queued behind an idle conversation. This limiter bounds what actually holds
 * memory, so many conversations can be open at once and only the builds and installs serialize.
 *
 * The default is deliberately small: `--memory 1g` is a ceiling, not an allocation, and a
 * typical Vite build peaks around 300-500 MB, so two containers fit next to Postgres and the
 * server on a 2 GB VM and four or more fit on 8 GB. Raise it with the host, not with hope.
 */
const hostLimiter = createLimiter(() => ({
  limit: positiveInt(process.env.SANDBOX_MAX_CONCURRENT, 2),
  queueLimit: positiveInt(process.env.SANDBOX_MAX_QUEUE, 32),
  waitTimeoutMs: positiveInt(process.env.SANDBOX_QUEUE_TIMEOUT_MS, 180_000),
  busyLabel: "Песочница",
}));

/**
 * Очередь одного аккаунта.
 *
 * Потолок хоста отвечает на вопрос «сколько контейнеров живёт на машине», но не на «кто их
 * занял»: один аккаунт с двумя параллельными сборками держал бы все места и остальные ждали бы
 * его. Поэтому у аккаунта своя очередь — не больше `concurrentSandbox` из тарифа. Лишняя команда
 * того же человека ждёт освобождения своего места и при этом **не занимает** место хоста, так что
 * другой пользователь проходит без задержки.
 *
 * Очередь, а не отказ: команды короткие, и ждать две секунды лучше, чем увидеть «занято» на
 * `git status`. Лимит `0` (переменная `SANDBOX_MAX_PER_USER=0`) отключает очередь аккаунта.
 */
type AccountGate = { limiter: ReturnType<typeof createLimiter>; limit: number };
const accountGates = new Map<string, AccountGate>();

function accountGate(userId: string, limit: number): AccountGate {
  const existing = accountGates.get(userId);
  if (existing) {
    // Предел читается на каждом acquire, поэтому смена тарифа подхватывается без пересоздания
    // очереди: пересоздание потеряло бы уже занятые места.
    existing.limit = limit;
    return existing;
  }
  let gate!: AccountGate;
  const limiter = createLimiter(() => ({
    limit: gate.limit,
    queueLimit: positiveInt(process.env.SANDBOX_MAX_QUEUE, 32),
    waitTimeoutMs: positiveInt(process.env.SANDBOX_QUEUE_TIMEOUT_MS, 180_000),
    busyLabel: "Песочница аккаунта",
  }));
  gate = { limiter, limit };
  accountGates.set(userId, gate);
  return gate;
}

/** Сколько аккаунт держит контейнеров прямо сейчас и сколько ему разрешено — для тестов и панели. */
export function accountSandboxStats(userId: string) {
  const gate = accountGates.get(userId);
  return { active: gate ? gate.limiter.stats().active : 0, limit: gate?.limit ?? 0 };
}

/** Для тестов: между проверками состояние очередей должно быть чистым. */
export function resetSandboxLimiters() {
  accountGates.clear();
}

export function sandboxQueueStats(): LimiterStats {
  return hostLimiter.stats();
}

/** Printed once at startup, next to the run limiter: what this host really runs at once. */
export function describeSandboxLimiter() {
  const stats = sandboxQueueStats();
  const perUser = process.env.SANDBOX_MAX_PER_USER?.trim();
  const memory = sandboxMemoryStats();
  return "контейнеров песочницы параллельно: " + stats.limit + ", очередь: " + stats.queueLimit +
    ", ожидание до " + Math.round(positiveInt(process.env.SANDBOX_QUEUE_TIMEOUT_MS, 180_000) / 1000) + " с" +
    "; на аккаунт: " + (perUser === "0" ? "без ограничения" : perUser || "по тарифу (1–3)") +
    "; память контейнеров (команды и долгие задания): до " + memory.limitMb + " МБ, " + describeSandboxMemoryMode() +
    "; cgroup песочниц: " + (sandboxCgroupParent() || "демона (slice не задан)");
}

export type SandboxSlotOptions = {
  signal?: AbortSignal;
  userId?: string;
  /** Потолок памяти контейнера (`--memory`). Из него считается общий бюджет песочницы. */
  memoryMb?: number;
};

/**
 * Занимает место и считает отказы: `/metrics` должен видеть, что машина упирается в предел, а не
 * что команды просто медленные. Само ожидание при этом остаётся молчаливым для пользователя.
 */
async function acquireSlot(limiter: ReturnType<typeof createLimiter>, signal?: AbortSignal): Promise<Slot> {
  try {
    return await limiter.acquire(signal);
  } catch (error) {
    if (error instanceof QueueFullError) noteSandboxQueueFull();
    else if (error instanceof QueueTimeoutError) noteSandboxWaitTimedOut();
    throw error;
  }
}

/**
 * Runs one sandbox command under the host limit and, when the owner is known, under the account's
 * own limit. Places are released on success, on failure and on a timeout (the release lives in
 * `finally`, because a leaked place would stop the host from ever running another command).
 */
export async function withSandboxSlot<T>(
  work: () => Promise<T>,
  options: SandboxSlotOptions | AbortSignal = {},
): Promise<T> {
  // Старый вызов `withSandboxSlot(fn, signal)` остаётся рабочим: сигнал — единственное, что
  // передавали сюда до появления квот. Проверка по форме, а не `instanceof`: сигнал может прийти
  // из другого realm, и тогда `instanceof AbortSignal` дал бы ложь.
  const looksLikeSignal = typeof (options as AbortSignal)?.aborted === "boolean" &&
    typeof (options as AbortSignal)?.addEventListener === "function";
  const signal = looksLikeSignal ? (options as AbortSignal) : (options as SandboxSlotOptions).signal;
  const userId = looksLikeSignal ? undefined : (options as SandboxSlotOptions).userId;
  const memoryMb = looksLikeSignal ? undefined : (options as SandboxSlotOptions).memoryMb;
  if (!userId) return runUnderHost(work, signal, memoryMb);

  const plan = await accountPlanFor(userId);
  const limit = concurrentSandboxLimitFor(plan);
  const slot: Slot | null = limit > 0 ? await acquireSlot(accountGate(userId, limit).limiter, signal) : null;
  try {
    return await runUnderHost(work, signal, memoryMb);
  } finally {
    slot?.release();
  }
}

async function runUnderHost<T>(
  work: () => Promise<T>,
  signal?: AbortSignal,
  memoryMb?: number,
): Promise<T> {
  const slot: Slot = await acquireSlot(hostLimiter, signal);
  // Память занимается после места и отпускается раньше него: если места не дождались, ожидание
  // памяти не должно держать место хоста. Бюджет общий с долгими заданиями (memory-budget.ts):
  // иначе четыре задания по 1 ГБ рядом с двумя командами давали 6 ГБ потолков на 2.7 ГБ машины.
  // `memoryMb` — потолок `--memory` этого контейнера: от него считается и стартовая доля, и
  // верхняя граница списания по замеру (`memory-mode.ts`).
  const ceilingMb = memoryMb ?? sandboxMemoryMb();
  let memory: SandboxMemoryReservation | null = null;
  try {
    memory = await reserveSandboxMemory(ceilingMb, {
      ...(signal ? { signal } : {}),
      label: "Песочница",
      ceilingMb,
    });
  } catch (error) {
    slot.release();
    throw error;
  }
  // Замер живёт в этой же асинхронной работе: `runDockerSandbox` сообщает пробе имя контейнера,
  // а бюджет уточняется по пику после команды. Без выборок (короткая команда, удалённый runner)
  // остаётся стартовая доля — она и есть консервативная оценка.
  const probe = createMemoryProbe();
  try {
    return await withMemoryProbe(probe, work);
  } finally {
    probe.stop();
    memory.settle(probe.samples ? probe.peakMb : null);
    memory.release();
    slot.release();
  }
}
