import { randomUUID } from "node:crypto";
import { dockerRunArgs } from "./docker/args.js";
import { dockerOptions } from "./docker/options.js";
import { openProjectForSandbox } from "./permissions.js";
import { resolveSandboxHost, sandboxHost, type SandboxHost } from "./host.js";
import { nodeId } from "../nodes/identity.js";
import type { DockerCliResult } from "./docker/types.js";
import { tailLogLines } from "../preview/log-lines.js";
import { memoryLimitMb, reserveSandboxMemory, type SandboxMemoryReservation } from "./memory-budget.js";
import { createMemoryProbe, type MemoryProbe } from "./memory-measure.js";
import { positiveInt, QueueTimeoutError } from "../concurrency.js";
import { secretEnvMaskMounts } from "./secret-mask.js";
import type { SandboxConfig } from "./sandbox-types.js";
import {
  createJobStallTracker,
  readJobActivity,
  sandboxJobMaxMs,
  sandboxJobStallMs,
} from "./job-stall.js";

export { sandboxJobMaxMs } from "./job-stall.js";

/**
 * Долгие команды песочницы.
 *
 * `terminal.exec` держит шаг агента, пока команда не закончится. Для `npm test` это нормально,
 * для сборки на двадцать минут — нет: шаг упирается в таймаут, а повторный запуск начинает работу
 * с нуля. Поэтому долгая команда запускается отдельным контейнером (`docker run -d`), а её вывод
 * читается хвостом через `terminal.tail`. Песочница при этом остаётся без сети, без Docker внутри
 * и с теми же масками секретных файлов, что и обычная команда.
 *
 * Контейнер живёт не вечно: у задания есть предельный срок (`SANDBOX_JOB_MAX_MS`, 5 минут) и
 * лимит одновременных заданий (`SANDBOX_MAX_JOBS` на хост, по умолчанию 4; одно на аккаунт). Иначе «долгая
 * команда» стала бы способом оставить память занятой навсегда. Если процесс перестал писать
 * вывод и не тратит CPU дольше `SANDBOX_JOB_STALL_MS` (75 секунд), задание считается зависшим
 * и снимается раньше срока. Состояние живёт в памяти сервера: после перезапуска задание не
 * продолжается, а контейнеры прошлого запуска убираются на старте.
 */

const JOB_PREFIX = "wnd-job-";
const MAX_LOG_CHARS = 10_000;
const DOCKER_TIMEOUT_MS = 20_000;
const MAX_TAIL_LINES = 400;
const JOB_WATCH_MS = 15_000;
const FINISHED_NOTE_TTL_MS = 30 * 60_000;
const FINISHED_NOTE_LIMIT = 200;

type JobRecord = {
  name: string;
  projectId: string;
  userId: string;
  command: string;
  cwd: string;
  startedAt: number;
  timer: NodeJS.Timeout;
  /** Таймер наблюдения за зависанием; снимается вместе с заданием. */
  watch?: NodeJS.Timeout;
  /** Учёт времени и освобождение памяти выполняются ровно один раз. */
  forgotten?: boolean;
  host: SandboxHost;
  /** Память, занятая под контейнер задания на всё время его жизни. */
  memory: SandboxMemoryReservation;
  /** Замер пика задания: `docker run -d` живёт минутами, и пик уточняет списание. */
  probe: MemoryProbe;
  /**
   * Что сделать после снятия контейнера. Задание пишет файлы в проект, но ответ агент получает
   * раньше: без этого хука размер проекта оставался старым до следующей правки и квота тарифа
   * не видела фондовую сборку.
   */
  onExit?: () => Promise<void> | void;
};

const jobs = new Map<string, JobRecord>();

/**
 * Что увидит `terminal.tail`, если задание сняли по сроку или из-за зависания: контейнера
 * уже нет, но последний вывод и причина должны остаться у агента.
 */
type FinishedJobNote = {
  projectId: string;
  userId: string;
  status: "timeout" | "stalled";
  note: string;
  logs: string;
  at: number;
};

const finishedNotes = new Map<string, FinishedJobNote>();

function rememberFinished(record: JobRecord, status: FinishedJobNote["status"], note: string, logs: string) {
  const now = Date.now();
  for (const [name, entry] of finishedNotes) {
    if (now - entry.at > FINISHED_NOTE_TTL_MS) finishedNotes.delete(name);
  }
  while (finishedNotes.size >= FINISHED_NOTE_LIMIT) {
    const oldest = finishedNotes.keys().next().value;
    if (oldest === undefined) break;
    finishedNotes.delete(oldest);
  }
  finishedNotes.set(record.name, {
    projectId: record.projectId,
    userId: record.userId,
    status,
    note,
    logs,
    at: now,
  });
}

function finishedNoteFor(projectId: string, userId: string, jobId: string) {
  const entry = finishedNotes.get(jobId);
  if (!entry) return null;
  if (Date.now() - entry.at > FINISHED_NOTE_TTL_MS) {
    finishedNotes.delete(jobId);
    return null;
  }
  if (entry.projectId !== projectId || entry.userId !== userId) return null;
  return entry;
}

function jobLimit() {
  const raw = Number(process.env.SANDBOX_MAX_JOBS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 4;
}

/**
 * Сколько долгих заданий может идти у одного аккаунта. По умолчанию одно: задание — самое долгое,
 * что занимает память (до получаса), и его пик измеряется, а не известен заранее. Второе задание
 * того же человека оставляло бы без памяти обычные команды — его собственные и чужие.
 */
function perAccountLimit() {
  const raw = Number(process.env.SANDBOX_JOBS_PER_ACCOUNT);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 1;
}

/**
 * Задание не влезло в лимит — это временное ограничение, а не ошибка проекта. Агент не должен
 * из-за него заканчивать работу: остальную часть задачи можно делать сейчас, а команду повторить
 * позже, когда место освободится.
 */
const TEMPORARY_LIMIT_NOTE =
  "Это временное ограничение, а не ошибка проекта: продолжите другую часть задачи и повторите terminal.start позже.";

/** Имя контейнера — одновременно идентификатор задания: по нему читаются логи и состояние. */
export function sandboxJobName(projectId: string) {
  const project = projectId.replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 60);
  return (JOB_PREFIX + project + "-" + randomUUID().slice(0, 8)).slice(0, 120);
}

export function isSandboxJobName(value: string) {
  return /^wnd-job-[A-Za-z0-9_.-]{1,112}$/.test(value);
}

type DockerResult = DockerCliResult;

function forgetJob(record: JobRecord) {
  // Задание может «закончиться» сразу с двух сторон: по таймеру срока и через `terminal.tail`,
  // который увидел остановленный контейнер. Память и время учитываются один раз.
  if (record.forgotten) return;
  record.forgotten = true;
  clearTimeout(record.timer);
  if (record.watch) clearInterval(record.watch);
  jobs.delete(record.name);
  // Сначала останавливаем замер, потом уточняем бюджет: иначе таймер мог бы добавить выборку
  // уже после освобождения и записать её в чужую (следующую) резервацию.
  record.probe.stop();
  record.memory.settle(record.probe.samples ? record.probe.peakMb : null);
  record.memory.release();
}

async function removeContainer(record: JobRecord) {
  await record.host.docker(["rm", "-f", record.name], DOCKER_TIMEOUT_MS).catch(() => undefined);
}

async function stopInternal(record: JobRecord) {
  forgetJob(record);
  await removeContainer(record);
  try {
    await record.onExit?.();
  } catch (error) {
    // Команда уже выполнена: сбой учёта не должен превращаться в ошибку терминала.
    console.warn("[jobs] не удалось выполнить действие после задания", error);
  }
}

/**
 * Снять задание по сроку или из-за зависания и запомнить последний вывод с причиной:
 * иначе `terminal.tail` ответит «задание не найдено» и агент не поймёт, что случилось.
 */
async function stopWithNote(record: JobRecord, status: FinishedJobNote["status"], note: string) {
  if (record.forgotten) return;
  const logsResult = await record.host
    .docker(["logs", "--tail", String(MAX_TAIL_LINES), record.name], DOCKER_TIMEOUT_MS)
    .catch(() => null);
  if (record.forgotten) return;
  const logs = logsResult && logsResult.code === 0
    ? [logsResult.stdout, logsResult.stderr].filter(Boolean).join("\n")
    : "";
  rememberFinished(record, status, note, logs);
  await stopInternal(record);
}

/**
 * Сколько долгих заданий живёт на хосте и каковы потолки. Нужно метрикам: задание держит
 * контейнер памяти до получаса, и без числа таких контейнеров перегрузка выглядит как «медленно».
 * Пределы берутся те же, что проверяет `startSandboxJob` — одна правка не должна разъезжаться с другой.
 */
export function sandboxJobCounts() {
  return { running: jobs.size, limit: jobLimit(), perAccountLimit: perAccountLimit() };
}

/** Активные задания проекта: по ним видно, что уже запущено, и можно остановить нужное. */
export function listSandboxJobs(projectId: string) {
  return [...jobs.values()]
    .filter(record => record.projectId === projectId)
    .sort((left, right) => left.startedAt - right.startedAt)
    .map(record => ({
      jobId: record.name,
      command: record.command,
      cwd: record.cwd,
      startedAt: new Date(record.startedAt).toISOString(),
      runningForSeconds: Math.round((Date.now() - record.startedAt) / 1000),
    }));
}

export type StartedSandboxJob = {
  ok: true;
  background: true;
  jobId: string;
  command: string;
  cwd: string;
  startedAt: string;
  maxLifetimeSeconds: number;
};

export async function startSandboxJob(
  config: SandboxConfig,
  userId: string,
  command: string,
  cwd: string,
  signal?: AbortSignal,
  /** Вызывается после снятия контейнера — на завершении, остановке и по таймауту. */
  onExit?: () => Promise<void> | void,
): Promise<StartedSandboxJob> {
  if ((process.env.SANDBOX_MODE ?? "docker") !== "docker") {
    throw new Error("Выполнение команды на хосте отключено. Установите SANDBOX_MODE=docker.");
  }
  if (signal?.aborted) throw Object.assign(new Error("Запуск агента отменён"), { name: "AbortError" });
  const active = [...jobs.values()];
  if (active.length >= jobLimit()) {
    throw new Error(
      "На этом хосте уже работают " + jobLimit() + " долгих заданий. Дождитесь завершения одного из них: " +
      "отсюда видны и останавливаются только задания этого проекта (terminal.jobs, terminal.stop). " + TEMPORARY_LIMIT_NOTE,
    );
  }
  if (active.filter(record => record.userId === userId).length >= perAccountLimit()) {
    throw new Error(
      "У аккаунта уже работает долгое задание. Если оно в этом проекте, найдите его через " +
      "terminal.jobs, прочитайте вывод через terminal.tail или остановите через terminal.stop; " +
      "задание другого проекта отсюда не видно и завершится само. " + TEMPORARY_LIMIT_NOTE,
    );
  }

  await openProjectForSandbox(config.root);
  const host=await resolveSandboxHost(config.node||nodeId());
  const masks = await secretEnvMaskMounts(config);
  if (signal?.aborted) throw Object.assign(new Error("Запуск агента отменён"), { name: "AbortError" });
  const name = sandboxJobName(config.projectId);
  const args = dockerRunArgs(
    config,
    cwd,
    dockerOptions(config),
    command,
    "none",
    name,
    masks,
    { detached: true, labels: { "webnestdev.job": "1", "webnestdev.project": config.projectId, "webnestdev.load": "job" } },
  );
  // Память занимается на всё время жизни контейнера задания. Раньше задание в предел
  // `withSandboxSlot` не входило вовсе: четыре задания по 1 ГБ могли стоять рядом с двумя
  // командами на машине с 2.7 ГБ доступной памяти, и OOM убивал не обязательно виновника.
  // Замер 24.11.2026 (node-1/node-2): 3886 МБ всего, 2.7–2.9 ГБ доступно, база платформы
  // ~0.7 ГБ, поэтому бюджет по умолчанию — 2048 МБ потолков (2 × 1 ГБ).
  // С `measured` занимается стартовая доля, а после задания бюджет уточняется по замеренному
  // пику: задание, которое ело 300 МБ, больше не держит гигабайт до конца.
  const memoryMb = memoryLimitMb(dockerOptions(config).memory, config.memoryMb);
  let memory: SandboxMemoryReservation;
  try {
    memory = await reserveSandboxMemory(memoryMb, {
      ...(signal ? { signal } : {}),
      label: "Память песочницы",
      waitMs: positiveInt(process.env.SANDBOX_JOB_MEMORY_WAIT_MS, 60_000),
      ceilingMb: memoryMb,
    });
  } catch (error) {
    if (error instanceof QueueTimeoutError) {
      throw new Error(
        "Сейчас нет свободной памяти под ещё одно долгое задание. Дождитесь завершения текущего; " +
        "своё задание этого проекта можно остановить через terminal.stop. " + TEMPORARY_LIMIT_NOTE,
      );
    }
    throw error;
  }
  let result: DockerResult;
  try {
    result = await host.docker(args);
  } catch (error) {
    memory.release();
    throw error;
  }
  if (result.code !== 0) {
    memory.release();
    const detail = (result.stderr || result.stdout).trim().slice(0, 500);
    throw new Error("Не удалось запустить долгую команду" + (detail ? ": " + detail : ""));
  }

  // Контейнер уже запущен: имя известно, и пик памяти теперь можно мерить, пока задание живо.
  const probe = createMemoryProbe();
  probe.track(name);
  const record: JobRecord = {
    name,
    projectId: config.projectId,
    userId,
    command,
    cwd,
    startedAt: Date.now(),
    timer: setTimeout(() => {
      const minutes = Math.max(1, Math.round(sandboxJobMaxMs() / 60_000));
      void stopWithNote(
        record,
        "timeout",
        "Задание остановлено по предельному сроку (" + minutes + " мин). Если результат ещё нужен, запустите команду снова через terminal.start.",
      );
    }, sandboxJobMaxMs()),
    host,
    memory,
    probe,
    ...(onExit ? { onExit } : {}),
  };
  record.timer.unref?.();
  jobs.set(name, record);

  // Наблюдение за зависанием: нет вывода и CPU больше порога `SANDBOX_JOB_STALL_MS` (75 с) —
  // снимаем контейнер, не дожидаясь общего срока. Ошибка замера задание не убивает.
  const tracker = createJobStallTracker(record.startedAt);
  let checking = false;
  const checkStall = async () => {
    if (checking || record.forgotten) return;
    checking = true;
    try {
      const activity = await readJobActivity(record.host, record.name);
      if (!record.forgotten && tracker.observe(Date.now(), activity)) {
        const seconds = Math.round(sandboxJobStallMs() / 1000);
        await stopWithNote(
          record,
          "stalled",
          "Задание остановлено: " + seconds + " с нет вывода в лог и процесс не использует CPU — похоже, оно зависло в ожидании ответа. Запустите команду снова через terminal.start, если результат ещё нужен.",
        );
      }
    } catch {
      // Наблюдение не должно ломать задание: следующий замер повторит проверку.
    } finally {
      checking = false;
    }
  };
  record.watch = setInterval(() => { void checkStall(); }, JOB_WATCH_MS);
  record.watch.unref?.();

  return {
    ok: true,
    background: true,
    jobId: name,
    command,
    cwd,
    startedAt: new Date(record.startedAt).toISOString(),
    maxLifetimeSeconds: Math.round(sandboxJobMaxMs() / 1000),
  };
}

export type SandboxJobTail = {
  ok: boolean;
  jobId: string;
  running: boolean;
  done: boolean;
  status: string;
  exitCode: number | null;
  logs: string;
  lines: number;
  totalLines: number;
  matchedLines: number;
  truncated: boolean;
  note: string;
  /** Отказ из-за выключенной сети — с объяснением, что делать вместо этого. */
  hint?: string;
  error?: string;
  missing?: boolean;
};

function readOwner(projectId: string, userId: string, jobId: string) {
  const record = jobs.get(jobId);
  if (!record) return null;
  // Чужое задание не отличается от исчезнувшего: имя контейнера не должно становиться способом
  // читать вывод другого проекта.
  if (record.projectId !== projectId || record.userId !== userId) return null;
  return record;
}

export async function tailSandboxJob(
  projectId: string,
  userId: string,
  jobId: string,
  requestedLines: number,
  grep = "",
): Promise<SandboxJobTail> {
  const record = readOwner(projectId, userId, jobId);
  if (!record) {
    const finished = finishedNoteFor(projectId, userId, jobId);
    if (finished) {
      const tail = tailLogLines(finished.logs, requestedLines, grep);
      let logs = tail.lines.join("\n");
      const truncated = logs.length > MAX_LOG_CHARS;
      if (truncated) logs = logs.slice(-MAX_LOG_CHARS);
      return {
        ok: true,
        jobId,
        running: false,
        done: true,
        status: finished.status,
        exitCode: null,
        logs,
        lines: tail.lines.length,
        totalLines: tail.total,
        matchedLines: tail.matched,
        truncated,
        note: finished.note,
      };
    }
    return {
      ok: false,
      jobId,
      running: false,
      done: true,
      status: "missing",
      exitCode: null,
      logs: "",
      lines: 0,
      totalLines: 0,
      matchedLines: 0,
      truncated: false,
      missing: true,
      error: "Задание не найдено: оно уже завершилось, было остановлено или сервер перезапускался.",
      note: "Запустите команду снова через terminal.start, если результат ещё нужен.",
    };
  }

  const [logsResult, stateResult] = await Promise.all([
    record.host.docker(["logs", "--tail", String(MAX_TAIL_LINES), jobId]),
    record.host.docker(["inspect", "--format", "{{.State.Status}}|{{.State.ExitCode}}", jobId]),
  ]);
  if (logsResult.code !== 0 && /no such container/i.test(logsResult.stderr)) {
    forgetJob(record);
    return {
      ok: false,
      jobId,
      running: false,
      done: true,
      status: "missing",
      exitCode: null,
      logs: "",
      lines: 0,
      totalLines: 0,
      matchedLines: 0,
      truncated: false,
      missing: true,
      error: "Контейнер задания уже удалён.",
      note: "Результат больше недоступен. Запустите команду снова, если он нужен.",
    };
  }

  const [status = "unknown", exitText = ""] = stateResult.stdout.trim().split("|");
  const exitCode = Number.isFinite(Number(exitText)) ? Number(exitText) : null;
  const running = status === "running" || status === "created" || status === "restarting";
  const done = !running;
  const combined = [logsResult.stdout, logsResult.stderr].filter(Boolean).join("\n");
  const tail = tailLogLines(combined, requestedLines, grep);
  let logs = tail.lines.join("\n");
  const truncated = logs.length > MAX_LOG_CHARS;
  if (truncated) logs = logs.slice(-MAX_LOG_CHARS);

  // Завершённое задание отдаёт вывод один раз: контейнер без `--rm` иначе оставался бы навсегда.
  if (done) await stopInternal(record);

  return {
    ok: true,
    jobId,
    running,
    done,
    status,
    exitCode: done ? exitCode : null,
    logs,
    lines: tail.lines.length,
    totalLines: tail.total,
    matchedLines: tail.matched,
    truncated,
    note: !tail.lines.length
      ? grep
        ? "В выводе нет строк с «" + grep + "». Попробуйте более короткое слово или вызовите без grep."
        : "Пока нет вывода: команда ещё ничего не написала."
      : done
        ? "Задание завершено, это последний доступный вывод."
        : "Задание ещё работает. Логи — снимок на текущий момент, повторите terminal.tail позже.",
  };
}

export async function stopSandboxJob(projectId: string, userId: string, jobId: string) {
  const record = readOwner(projectId, userId, jobId);
  if (!record) {
    return {
      ok: false,
      jobId,
      stopped: false,
      error: "Задание не найдено: оно уже завершилось или было остановлено.",
    };
  }
  await stopInternal(record);
  return { ok: true, jobId, stopped: true, note: "Задание остановлено, контейнер удалён." };
}

/**
 * Убирает задания прошлого запуска сервера. Они принадлежат контейнерам, а не процессу Node:
 * после падения или перезапуска их никто не сможет прочитать, но память они продолжат занимать.
 * `SANDBOX_JOBS_REAP_ON_START=0` выключает уборку для хоста с несколькими репликами.
 */
export async function cleanupSandboxJobs() {
  if (process.env.SANDBOX_JOBS_REAP_ON_START === "0") return { removed: 0 };
  const listed = await sandboxHost().docker(["ps", "-aq", "--filter", "label=webnestdev.job=1"]);
  if (listed.code !== 0) return { removed: 0 };
  const ids = listed.stdout.split(/\s+/).filter(Boolean);
  if (ids.length) await sandboxHost().docker(["rm", "-f", ...ids]);
  return { removed: ids.length };
}
