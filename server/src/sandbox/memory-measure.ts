/**
 * Замер фактической памяти контейнера песочницы.
 *
 * Контейнер команды живёт внутри `runDockerSandbox`, а бюджет памяти — снаружи, в
 * `sandbox-limiter.ts`/`jobs.ts`. Передавать имя контейнера через все слои было бы лишним
 * параметром в каждом вызове, поэтому замер привязывается к текущей асинхронной работе
 * (`AsyncLocalStorage`): лимитер открывает «пробу», а `runDockerSandbox` сообщает ей имя
 * контейнера одной строкой.
 *
 * Замер идёт через `docker stats --no-stream` (в production CLI говорит с брокером, а не с
 * демоном). Потоковая статистика запрещена политикой брокера и не нужна: один замер — одно
 * короткое чтение cgroup. Первый замер через секунду, дальше раз в пять: короткая сборка
 * успевает вырасти и умереть между двумя шагами таймера, и без раннего замера её пик был бы
 * потерян.
 *
 * Проб не видит чужих контейнеров: у неё только имя того, что запустил этот же вызов. Если Docker
 * недоступен или CLI нет (например, команда выполняется на удалённом runner, где пробы нет),
 * замер просто не даёт выборок, и бюджет остаётся на стартовой доле — это не ошибка команды.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";

const FIRST_SAMPLE_MS = 1_000;
const SAMPLE_MS = 5_000;
const STATS_TIMEOUT_MS = 4_000;

export type MemoryProbe = {
  /** Начать следить за контейнером. Повторный вызов для того же имени ничего не добавляет. */
  track(container: string): void;
  /** Остановить таймеры; выборки, начатые до остановки, больше не учитываются. */
  stop(): void;
  readonly samples: number;
  readonly peakMb: number;
};

/** Один замер памяти контейнера в МБ; `null` — Docker не ответил или контейнера уже нет. */
export type DockerStatsRunner = (container: string) => Promise<number | null>;

/**
 * `23.5MiB / 1GiB` → 23.5. Docker печатает двоичные единицы (`KiB`, `MiB`, `GiB`); байты и
 * десятичные (`MB`, `GB`) тоже принимаются, чтобы формат CLI не был единственной опорой.
 */
export function parseMemUsageMb(raw: string): number | null {
  // Docker печатает `23.5MiB / 1GiB`: нужна первая часть (занято), вторая — потолок.
  const [used = ""] = String(raw).split("/");
  const match = /^([0-9]+(?:\.[0-9]+)?)\s*(B|KiB|MiB|GiB|TiB|kB|MB|GB|TB)$/i.exec(used.trim());
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount < 0) return null;
  const unit = match[2].toLowerCase();
  const bytes = unit === "b" ? amount
    : unit === "kib" ? amount * 1024
      : unit === "mib" ? amount * 1024 * 1024
        : unit === "gib" ? amount * 1024 * 1024 * 1024
          : unit === "tib" ? amount * 1024 * 1024 * 1024 * 1024
            : unit === "kb" ? amount * 1000
              : unit === "mb" ? amount * 1000 * 1000
                : unit === "gb" ? amount * 1000 * 1000 * 1000
                  : amount * 1000 * 1000 * 1000 * 1000;
  return bytes / (1024 * 1024);
}

/** `docker stats` для одного контейнера: только память, без CPU и сети. */
export function dockerStatsRunner(container: string): Promise<number | null> {
  return new Promise(resolve => {
    execFile(
      "docker",
      ["stats", "--no-stream", "--no-trunc", "--format", "{{.MemUsage}}", container],
      { timeout: STATS_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => {
        if (error) return resolve(null);
        resolve(parseMemUsageMb(String(stdout ?? "")));
      },
    );
  });
}

export type ProbeTimings = { firstMs: number; intervalMs: number };

/** Проба с таймерами. `run` и сроки подменяются в тестах: настоящий Docker для проверки не нужен. */
export function createMemoryProbe(
  run: DockerStatsRunner = dockerStatsRunner,
  timings: ProbeTimings = { firstMs: FIRST_SAMPLE_MS, intervalMs: SAMPLE_MS },
): MemoryProbe {
  let peakMb = 0;
  let samples = 0;
  let stopped = false;
  const timers = new Set<NodeJS.Timeout>();
  const tracked = new Set<string>();

  const sample = (container: string) => {
    void run(container)
      .then(value => {
        if (stopped || value === null) return;
        samples += 1;
        if (value > peakMb) peakMb = value;
      })
      .catch(() => undefined);
  };

  return {
    track(container) {
      if (stopped || !container || tracked.has(container)) return;
      tracked.add(container);
      const first = setTimeout(() => {
        sample(container);
        const interval = setInterval(() => sample(container), timings.intervalMs);
        interval.unref?.();
        timers.add(interval);
      }, timings.firstMs);
      first.unref?.();
      timers.add(first);
    },
    stop() {
      stopped = true;
      for (const timer of timers) {
        clearTimeout(timer);
        clearInterval(timer);
      }
      timers.clear();
    },
    get samples() {
      return samples;
    },
    get peakMb() {
      return peakMb;
    },
  };
}

const storage = new AsyncLocalStorage<MemoryProbe>();

/** Выполнить работу внутри пробы: всё, что она запустит, сможет сообщить имя контейнера. */
export function withMemoryProbe<T>(probe: MemoryProbe, work: () => T): T {
  return storage.run(probe, work);
}

/** Сообщить текущей пробе имя контейнера. Вне пробы (удалённый runner, предпросмотр) — ничего. */
export function trackContainerMemory(container: string): void {
  storage.getStore()?.track(container);
}
