/**
 * Последний предохранитель процесса.
 *
 * В Node 15+ промис без `.catch()` завершает процесс, а синхронный `throw` в колбэке таймера
 * (`setInterval`, обработчик события) не ловится ничем. Без этих двух обработчиков падение
 * обходит штатную остановку: `beginShutdown` не вызывается, `onClose` не закрывает хранилище и
 * не снимает heartbeat, идущие запуски агента обрываются на середине шага.
 *
 * Политика здесь одна: авария — это остановка, а не «продолжаем работать». Состояние после
 * неизвестной ошибки не считается целым, поэтому процесс не остаётся жить, а новый поднимает
 * супервизор (`restart: unless-stopped`). Отличие от дефолта Node — структурированный лог,
 * один вызов `shutdown` и страховочный выход, если остановка зависла.
 *
 * Модуль намеренно не знает про Fastify и коды выхода: решение, каким кодом и с каким окном
 * завершаться, принимает вызывающий (см. `shutdown` в index.ts).
 */

export type ProcessGuardOrigin = "unhandledRejection" | "uncaughtException";

export type ProcessGuardEvent = {
  origin: ProcessGuardOrigin;
  /** Текст ошибки; для не-Error значения — `String(value)`. */
  reason: string;
  stack: string | null;
  processPid: number;
  uptimeSec: number;
  rssBytes: number;
};

export type ProcessGuardOptions = {
  /** Штатная остановка: новый запуск агента не планируется. */
  shutdown: (origin: ProcessGuardOrigin) => void;
  log: (event: ProcessGuardEvent) => void;
  /** Аварийный выход, если остановка не уложилась в `timeoutMs`. В тестах подменяется. */
  exit?: (code: number) => void;
  timeoutMs?: number;
  /** Планировщик страховочного таймера: тест срабатывает им вручную. */
  schedule?: (callback: () => void, ms: number) => void;
};

export type ProcessGuards = {
  onUnhandledRejection: (reason: unknown) => void;
  onUncaughtException: (error: unknown) => void;
  /** Первая авария уже обрабатывается: повторные только логируются. */
  started: () => boolean;
};

/** Сколько ждать штатную остановку, прежде чем выйти самим. */
const DEFAULT_TIMEOUT_MS = 10_000;

function describe(value: unknown): { reason: string; stack: string | null } {
  if (value instanceof Error) {
    return { reason: value.message || value.name, stack: value.stack ?? null };
  }
  return { reason: String(value), stack: null };
}

/**
 * Обработчики без подписки на `process`: их можно вызвать в тесте, не убивая тестовый процесс.
 */
export function createProcessGuards(options: ProcessGuardOptions): ProcessGuards {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const schedule = options.schedule ?? ((callback: () => void, ms: number) => { setTimeout(callback, ms); });
  let started = false;
  let exited = false;

  const finish = (code: number) => {
    if (exited) return;
    exited = true;
    exit(code);
  };

  const report = (event: ProcessGuardEvent) => {
    // Ошибка самого лога (сериализация, закрытый stdout) не должна оставить процесс без остановки.
    try {
      options.log(event);
    } catch {
      // намеренно: ниже всё равно вызывается shutdown
    }
  };

  const handle = (origin: ProcessGuardOrigin, value: unknown) => {
    const { reason, stack } = describe(value);
    report({
      origin,
      reason,
      stack,
      processPid: process.pid,
      uptimeSec: Math.round(process.uptime()),
      rssBytes: process.memoryUsage().rss,
    });
    if (started) return;
    started = true;
    // Живой WebSocket или зависшее соединение с базой могут держать `app.close()`; выход не ждёт.
    schedule(() => finish(1), timeoutMs);
    try {
      options.shutdown(origin);
    } catch {
      finish(1);
    }
  };

  return {
    onUnhandledRejection: reason => handle("unhandledRejection", reason),
    onUncaughtException: error => handle("uncaughtException", error),
    started: () => started,
  };
}

/** Подписывает обработчики на процесс. Вызывается один раз при старте, до первых `void`-вызовов. */
export function installProcessGuards(options: ProcessGuardOptions): void {
  const guards = createProcessGuards(options);
  process.on("unhandledRejection", guards.onUnhandledRejection);
  process.on("uncaughtException", guards.onUncaughtException);
}
