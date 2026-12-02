import { activeRunTotal } from "../agent/active-runs.js";
import { runQueueStats } from "../agent/run-limiter.js";
import { sandboxQueueStats } from "../sandbox/sandbox-limiter.js";
import { sandboxJobCounts } from "../sandbox/jobs.js";
import { sandboxMemoryStats } from "../sandbox/memory-budget.js";
import { sandboxQueueRejections } from "../sandbox/queue-counters.js";
import { renderProviderMetrics } from "../provider/provider-telemetry.js";
import { poolStats } from "../storage/pg.js";
import { renderResponseMetrics } from "./request-metrics.js";

/**
 * Метрики для Prometheus без клиентской библиотеки: формат текстовый и стабильный, а лишняя
 * зависимость в сервере не нужна. Набор намеренно маленький — сборка, процесс и очереди
 * (запуски агента и контейнеры песочницы). Этого достаточно, чтобы отличить «сервер жив, но
 * работа ждёт свободного места» от «процесс упал», не открывая `/api/health` с его внутренними
 * путями. Числа очередей видит только эксплуатация: человеку ожидание не показывается — вместо
 * него нейтральные состояния подготовки (`agent/wait-activity.ts`).
 */
type MetricsInput = {
  build: string;
  node: string;
  uptimeSeconds?: number;
  memory?: NodeJS.MemoryUsage;
  /** Диск тома песочниц. `null` — не прочитан: тогда строк нет, и алерт молчит отдельно. */
  disk?: { usedPercent: number; freeMb: number } | null;
};

/**
 * Соединения пулов API и длинной полосы: занято, свободно, ждёт слота.
 *
 * Без этих чисел исчерпание пула видно только по 500-м, а вопрос «ждали слот или база
 * тормозит» остаётся без ответа. Пул ещё не создан — строк нет, но это не ошибка.
 */
function poolMetrics(): string[] {
  const stats = poolStats();
  const rows: string[] = [];
  for (const [lane, values] of [["api", stats.api], ["long", stats.long]] as const) {
    if (!values) continue;
    rows.push(
      'webnestdev_pg_pool_connections{pool="' + lane + '",state="total"} ' + values.total,
      'webnestdev_pg_pool_connections{pool="' + lane + '",state="idle"} ' + values.idle,
      'webnestdev_pg_pool_connections{pool="' + lane + '",state="waiting"} ' + values.waiting,
    );
  }
  if (!rows.length) return [];
  return [
    "# HELP webnestdev_pg_pool_connections PostgreSQL pool connections by pool and state.",
    "# TYPE webnestdev_pg_pool_connections gauge",
    ...rows,
  ];
}

function label(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function gauge(name: string, help: string, value: number) {
  return ["# HELP " + name + " " + help, "# TYPE " + name + " gauge", name + " " + value];
}

/** Счётчик с одним лейблом `reason`: HELP и TYPE печатаются один раз на все значения. */
function counter(name: string, help: string, rows: Array<[string, number]>) {
  return [
    "# HELP " + name + " " + help,
    "# TYPE " + name + " counter",
    ...rows.map(([reason, value]) => name + '{reason="' + label(reason) + '"} ' + value),
  ];
}

export function renderPrometheusMetrics(input: MetricsInput): string {
  const memory = input.memory ?? process.memoryUsage();
  const uptime = input.uptimeSeconds ?? process.uptime();
  const queue = runQueueStats();
  const sandbox = sandboxQueueStats();
  const rejections = sandboxQueueRejections();
  const jobs = sandboxJobCounts();
  const sandboxMemory = sandboxMemoryStats();
  const lines = [
    "# HELP webnestdev_build_info Build and node currently serving requests.",
    "# TYPE webnestdev_build_info gauge",
    'webnestdev_build_info{build="' + label(input.build) + '",node="' + label(input.node) + '"} 1',
    ...gauge("webnestdev_uptime_seconds", "Process uptime in seconds.", uptime),
    ...gauge("webnestdev_process_resident_memory_bytes", "Resident memory of the server process.", memory.rss),
    ...gauge("webnestdev_process_heap_used_bytes", "V8 heap used by the server process.", memory.heapUsed),
    // Ответы по классам и соединения пулов: первые два ряда, по которым ставятся алерты
    // «сервер отвечает 5xx» и «пул исчерпан» (см. deploy/monitoring/alerts.yml).
    ...renderResponseMetrics(),
    ...poolMetrics(),
    ...(input.disk
      ? [
          ...gauge("webnestdev_disk_used_percent", "Disk used on the sandbox volume, percent.", Math.round(input.disk.usedPercent * 10) / 10),
          ...gauge("webnestdev_disk_free_bytes", "Free bytes on the sandbox volume.", Math.round(input.disk.freeMb * 1024 * 1024)),
        ]
      : []),
    ...gauge("webnestdev_agent_runs_active", "Agent runs currently executing in this process.", activeRunTotal()),
    ...gauge("webnestdev_agent_run_slots", "Configured concurrent agent run slots.", queue.limit),
    ...gauge("webnestdev_agent_runs_queued", "Agent runs waiting for a slot.", queue.queued),
    ...gauge("webnestdev_agent_queue_slots", "Configured agent queue slots.", queue.queueLimit),
    ...gauge("webnestdev_sandbox_active_containers", "Sandbox containers running in this process.", sandbox.active),
    ...gauge("webnestdev_sandbox_slots", "Configured concurrent sandbox container slots.", sandbox.limit),
    ...gauge("webnestdev_sandbox_commands_waiting", "Sandbox commands waiting for a container slot.", sandbox.queued),
    ...gauge("webnestdev_sandbox_queue_slots", "Configured sandbox queue slots.", sandbox.queueLimit),
    ...gauge("webnestdev_sandbox_jobs_running", "Long-running terminal jobs holding a container.", jobs.running),
    ...gauge("webnestdev_sandbox_job_slots", "Configured long-running job slots.", jobs.limit),
    ...gauge("webnestdev_sandbox_memory_used_mb", "Memory ceilings reserved by sandbox containers and jobs.", sandboxMemory.usedMb),
    ...gauge("webnestdev_sandbox_memory_budget_mb", "Memory budget shared by sandbox commands and long jobs.", sandboxMemory.limitMb),
    ...gauge("webnestdev_sandbox_memory_waiting", "Sandbox containers waiting for memory budget.", sandboxMemory.waiting),
    ...counter("webnestdev_sandbox_rejected_total", "Sandbox commands that got no container place, by reason.", [
      ["queue_full", rejections.queueFull],
      ["wait_timeout", rejections.waitTimedOut],
    ]),
    // Маршруты ИИ: ответы, задержка до первого байта, отказы по причине, падения запусков и срезы
    // контекста. Без этого блока об отказах провайдеров узнавали из жалоб пользователей.
    ...renderProviderMetrics(),
  ];
  return lines.join("\n") + "\n";
}
