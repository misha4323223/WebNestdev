/**
 * Срок фонового задания и защита от зависания.
 *
 * Задание запускается через `terminal.start` и живёт до `SANDBOX_JOB_MAX_MS` (по умолчанию
 * 5 минут). Этого хватает сборке или набору тестов, но не превращает задание в способ
 * держать контейнер вечно. Если команда перестала писать вывод и не тратит CPU дольше
 * `SANDBOX_JOB_STALL_MS` (по умолчанию 75 секунд), она считается зависшей в ожидании ответа
 * (например, внешнего сервера), и её контейнер снимается раньше срока.
 *
 * Оба признака читаются разрешёнными на runner командами: `docker stats --no-stream` для CPU и
 * `docker logs --tail 1 --timestamps` для времени последней строки вывода. Если Docker не
 * ответил хотя бы на один из них, задание не останавливается: лучше дождаться срока, чем
 * убить живую сборку из-за временной ошибки.
 */

export const DEFAULT_JOB_MAX_MS = 5 * 60_000;
export const MAX_JOB_MS = 2 * 60 * 60_000;
export const DEFAULT_JOB_STALL_MS = 75_000;
/** Процент CPU, ниже которого контейнер считается простаивающим. */
export const JOB_CPU_IDLE_PERCENT = 1;

const STATS_TIMEOUT_MS = 8_000;

/** Предельный срок задания: после него контейнер снимается, даже если команда ещё работает. */
export function sandboxJobMaxMs() {
  const raw = Number(process.env.SANDBOX_JOB_MAX_MS);
  return Number.isFinite(raw) && raw >= 60_000 ? Math.min(raw, MAX_JOB_MS) : DEFAULT_JOB_MAX_MS;
}

/** Сколько секунд без вывода и без CPU считать зависанием. По умолчанию 75 (60–90). */
export function sandboxJobStallMs() {
  const raw = Number(process.env.SANDBOX_JOB_STALL_MS);
  return Number.isFinite(raw) && raw >= 30_000 ? Math.min(raw, 30 * 60_000) : DEFAULT_JOB_STALL_MS;
}

/** `"12.34%"` → 12.34; `"--"` и мусор — `null` (замера нет, а не ноль). */
export function parseJobCpuPercent(raw: string): number | null {
  const text = String(raw ?? "").trim();
  if (!/^[0-9]+(?:\.[0-9]+)?%?$/.test(text)) return null;
  const value = Number(text.replace("%", ""));
  return Number.isFinite(value) ? value : null;
}

/**
 * Время последней строки из `docker logs --timestamps`. Docker печатает наносекунды, а
 * `Date.parse` надёжно понимает миллисекунды, поэтому доля секунды обрезается до трёх знаков.
 */
export function parseJobLogTimestamp(raw: string): number | null {
  const lines = String(raw ?? "").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index--) {
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})/.exec(lines[index]);
    if (!match) continue;
    const millis = (match[2] ?? "").slice(0, 3).padEnd(3, "0");
    const parsed = Date.parse(match[1] + "." + millis + match[3]);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export type JobActivity = {
  /** Процент CPU контейнера; `null` — замера нет. */
  cpuPercent: number | null;
  /** Время последней строки вывода; `null` — вывода ещё не было. */
  logAt: number | null;
  /** Удалось ли прочитать логи. Без этого признака останавливать задание нельзя. */
  logsRead: boolean;
};

export type JobStallTracker = {
  /** Отметить активность по свежему замеру; `true` — пора останавливать задание. */
  observe(now: number, activity: JobActivity): boolean;
  readonly lastActivityAt: number;
};

/**
 * Чистая логика наблюдения: вывод или CPU сбрасывает простой, тишина без CPU — копит.
 * Активность учитывается только при успешном чтении обоих признаков.
 */
export function createJobStallTracker(
  startedAt: number,
  limitMs: number = sandboxJobStallMs(),
): JobStallTracker {
  let lastActivityAt = startedAt;
  let lastLogAt = startedAt;

  return {
    observe(now, activity) {
      if (!activity.logsRead || activity.cpuPercent === null) return false;
      if (activity.logAt !== null && activity.logAt > lastLogAt) {
        lastLogAt = activity.logAt;
        lastActivityAt = Math.max(lastActivityAt, Math.min(now, activity.logAt));
      }
      if (activity.cpuPercent >= JOB_CPU_IDLE_PERCENT) {
        lastActivityAt = Math.max(lastActivityAt, now);
      }
      return now - lastActivityAt >= limitMs;
    },
    get lastActivityAt() {
      return lastActivityAt;
    },
  };
}

export type JobActivityHost = {
  docker(args: string[], timeoutMs?: number): Promise<{ code: number; stdout: string; stderr: string }>;
};

/** Один замер активности контейнера задания: CPU и время последнего вывода. */
export async function readJobActivity(host: JobActivityHost, container: string): Promise<JobActivity> {
  const [stats, logs] = await Promise.all([
    host.docker(
      ["stats", "--no-stream", "--no-trunc", "--format", "{{.CPUPerc}}", container],
      STATS_TIMEOUT_MS,
    ).catch(() => null),
    host.docker(
      ["logs", "--tail", "1", "--timestamps", container],
      STATS_TIMEOUT_MS,
    ).catch(() => null),
  ]);
  const cpuPercent = stats && stats.code === 0 ? parseJobCpuPercent(stats.stdout) : null;
  const logsRead = Boolean(logs && logs.code === 0);
  const logAt = logsRead && logs ? parseJobLogTimestamp(logs.stdout + "\n" + logs.stderr) : null;
  return { cpuPercent, logAt, logsRead };
}
