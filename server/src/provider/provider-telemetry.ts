/**
 * Память маршрутов и метрики провайдеров.
 *
 * Две вещи в одном месте, потому что источник у них один — результат запроса к маршруту:
 *
 * 1. **Память** о том, что маршрут делал: сколько раз ответил, какие отказы получал и по какой
 *    причине. Отказ формы (имя инструмента, картинки, рассуждение) не означает, что маршрут
 *    сломан, — он означает, что этот запрос ему не подошёл. Раньше мы этого не различали: ставили
 *    маршрут на пять минут в паузу и не знали, что именно произошло.
 * 2. **Метрики** для `/metrics`: запросы по маршруту и модели, задержка до первого байта,
 *    отказы по причине, падения запусков по коду, срезы контекста. До этого у ИИ-пути не было ни
 *    одного показателя, и об отказах эксплуатация узнавала от пользователей.
 *
 * Память ограничена по числу маршрутов: каталог шлюза меняется, и без предела карта росла бы
 * вместе с числом встреченных имён. Вытесняется самый давно встреченный маршрут — не тот, у
 * которого больше отказов: иначе «плохой» маршрут оставался бы привилегированным.
 *
 * Содержимого запросов здесь нет и быть не должно: только имена маршрута и модели, коды, причина
 * отказа словами провайдера (она не содержит данных пользователя) и времена.
 */
import type { RefusalShape } from "./provider-refusals.js";
import { countWindow, resetProviderWindows, windowRate, type WindowRate } from "./provider-window.js";

export type ProviderOutcome = "ok" | "refused" | "refused-shape" | "rate" | "auth" | "unavailable" | "network";

const MAX_ROUTES = 200;

export type RouteStats = {
  route: string;
  model: string;
  requests: number;
  /** Суммарное время до первого байта: по нему считается средняя задержка маршрута. */
  latencyMsTotal: number;
  latencyMsMax: number;
  outcomes: Record<ProviderOutcome, number>;
  refusals: Partial<Record<RefusalShape, number>>;
  lastRefusalAt: number | null;
  /** Последняя причина словами провайдера — для лога и разбора, без данных пользователя. */
  lastDetail: string;
  lastOkAt: number | null;
  lastSeenAt: number;
};

const routes = new Map<string, RouteStats>();
const runFailures = new Map<string, number>();
/** Ключи окна: маршрут и общий счётчик запусков. Окно — отдельный модуль provider-window.ts. */
const RUN_WINDOW = "runs";
function routeWindowKey(route: string, model: string) {
  return "provider|" + route + "|" + model;
}
const contextTrims = new Map<string, number>();
const failovers = new Map<string, number>();
/**
 * Последние ответы модели с расходом входа и кэша: по ним считается доля за окно.
 * Хранится ограниченный хвост, чтобы память процесса не росла вместе с числом запросов.
 */
const CACHE_SAMPLES_MAX = 400;
const cacheSamples: { at: number; prompt: number; cached: number }[] = [];

function emptyOutcomes(): Record<ProviderOutcome, number> {
  return { ok: 0, refused: 0, "refused-shape": 0, rate: 0, auth: 0, unavailable: 0, network: 0 };
}

/** Идентификатор маршрута: адрес шлюза, модель и выбранный upstream (или auto). */
export function routeKey(baseUrl: string, model: string, upstream?: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  return base + "|" + model.trim() + "|" + (upstream && upstream.trim() ? upstream.trim() : "auto");
}

function touch(route: string, model: string): RouteStats {
  const key = route + "|" + model;
  const existing = routes.get(key);
  if (existing) return existing;
  const created: RouteStats = {
    route,
    model,
    requests: 0,
    latencyMsTotal: 0,
    latencyMsMax: 0,
    outcomes: emptyOutcomes(),
    refusals: {},
    lastRefusalAt: null,
    lastDetail: "",
    lastOkAt: null,
    lastSeenAt: Date.now(),
  };
  routes.set(key, created);
  if (routes.size > MAX_ROUTES) {
    let oldestKey: string | null = null;
    let oldestAt = Number.POSITIVE_INFINITY;
    for (const [key, stats] of routes) {
      if (stats.lastSeenAt < oldestAt) {
        oldestAt = stats.lastSeenAt;
        oldestKey = key;
      }
    }
    if (oldestKey) routes.delete(oldestKey);
  }
  return created;
}

export type ProviderRequestRecord = {
  route: string;
  model: string;
  outcome: ProviderOutcome;
  /** Время до первого байта ответа. */
  latencyMs?: number;
  shape?: RefusalShape;
  detail?: string;
};

export function recordProviderRequest(record: ProviderRequestRecord): void {
  const stats = touch(record.route, record.model);
  const at = Date.now();
  stats.requests++;
  stats.outcomes[record.outcome]++;
  stats.lastSeenAt = at;
  // Окно для алертов: итоги за жизнь процесса не отличают вспышку отказов от старого сбоя.
  countWindow(routeWindowKey(record.route, record.model), "total", at);
  if (record.outcome !== "ok") countWindow(routeWindowKey(record.route, record.model), "bad", at);
  if (record.latencyMs !== undefined && Number.isFinite(record.latencyMs)) {
    const value = Math.max(0, Math.round(record.latencyMs));
    stats.latencyMsTotal += value;
    stats.latencyMsMax = Math.max(stats.latencyMsMax, value);
  }
  if (record.outcome === "ok") {
    stats.lastOkAt = at;
    return;
  }
  if (record.shape && record.shape !== "unknown") {
    stats.refusals[record.shape] = (stats.refusals[record.shape] ?? 0) + 1;
  }
  stats.lastRefusalAt = at;
  if (record.detail) stats.lastDetail = record.detail.slice(0, 300);
}

/** Падение запуска с кодом (или без): панель показывает текст, эксплуатация — счётчик. */
export function recordRunFailure(code: string): void {
  const key = code && code.trim() ? code.trim() : "unknown";
  runFailures.set(key, (runFailures.get(key) ?? 0) + 1);
  countWindow(RUN_WINDOW, "bad");
}

/** Начало запуска: знаменатель доли упавших запусков за окно. */
export function recordRunStarted(): void {
  countWindow(RUN_WINDOW, "total");
}

/** Доля отказов маршрута за окно — для алертов, а не для `/metrics`. */
export function providerWindowShare(route: string, model: string, now = Date.now()): WindowRate {
  return windowRate(routeWindowKey(route, model), now);
}

/** Доля упавших запусков агента за окно. */
export function runFailureWindow(now = Date.now()): WindowRate {
  return windowRate(RUN_WINDOW, now);
}

/** Расход одного ответа: сколько входа пришло из кэша провайдера. */
export function recordCacheUsage(promptTokens: number, cachedTokens: number, at = Date.now()): void {
  const prompt = Math.max(0, Math.round(Number(promptTokens) || 0));
  if (!prompt) return;
  cacheSamples.push({ at, prompt, cached: Math.min(prompt, Math.max(0, Math.round(Number(cachedTokens) || 0))) });
  if (cacheSamples.length > CACHE_SAMPLES_MAX) cacheSamples.splice(0, cacheSamples.length - CACHE_SAMPLES_MAX);
}

export type CacheWindow = { requests: number; prompt: number; cached: number; share: number | null };

/** Доля кэша за окно (по умолчанию пять минут): `null` — запросов не было. */
export function cacheUsageWindow(now = Date.now(), windowMs = 5 * 60_000): CacheWindow {
  const from = now - windowMs;
  let prompt = 0;
  let cached = 0;
  let requests = 0;
  for (const sample of cacheSamples) {
    if (sample.at < from) continue;
    prompt += sample.prompt;
    cached += sample.cached;
    requests++;
  }
  return { requests, prompt, cached, share: prompt > 0 ? cached / prompt : null };
}

/** Срез контекста: причина важнее факта — по ней видно, размер или число сообщений режет шаг. */
export function recordContextTrim(reason: "tokens" | "count" | "both"): void {
  contextTrims.set(reason, (contextTrims.get(reason) ?? 0) + 1);
}

/** Переключение между маршрутами: сколько раз цепочка уходила дальше из-за отказа. */
export function recordProviderFailover(label: string): void {
  const key = label || "unknown";
  failovers.set(key, (failovers.get(key) ?? 0) + 1);
}

export function routeStatsSnapshot(): RouteStats[] {
  return [...routes.values()].map(stats => ({ ...stats, outcomes: { ...stats.outcomes }, refusals: { ...stats.refusals } }));
}

export function routeStats(route: string, model: string): RouteStats | undefined {
  return routes.get(route + "|" + model);
}

/** Тестам нужна чистая память: наблюдение одного прогона не должно влиять на следующий. */
export function resetProviderTelemetry(): void {
  routes.clear();
  runFailures.clear();
  contextTrims.clear();
  failovers.clear();
  cacheSamples.length = 0;
  resetProviderWindows();
}

function label(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

/** Метрики в текстовом формате Prometheus: без клиентской библиотеки, как остальной `/metrics`. */
export function renderProviderMetrics(): string[] {
  const lines: string[] = [];
  const stats = [...routes.values()];
  if (stats.length) {
    lines.push("# HELP webnestdev_provider_requests_total Ответы маршрутов ИИ по итогу запроса.");
    lines.push("# TYPE webnestdev_provider_requests_total counter");
    for (const item of stats) {
      for (const [outcome, count] of Object.entries(item.outcomes)) {
        if (!count) continue;
        lines.push(
          "webnestdev_provider_requests_total{route=\"" + label(item.route) + "\",model=\"" + label(item.model) +
            "\",outcome=\"" + label(outcome) + "\"} " + count,
        );
      }
    }
    lines.push("# HELP webnestdev_provider_latency_ms_sum Время до первого байта ответа, сумма по маршруту.");
    lines.push("# TYPE webnestdev_provider_latency_ms_sum counter");
    lines.push("# HELP webnestdev_provider_latency_ms_count Число измеренных ответов маршрута.");
    lines.push("# TYPE webnestdev_provider_latency_ms_count counter");
    const measured = stats.filter(item => item.outcomes.ok > 0);
    for (const item of measured) {
      const labels = "{route=\"" + label(item.route) + "\",model=\"" + label(item.model) + "\"}";
      lines.push("webnestdev_provider_latency_ms_sum" + labels + " " + item.latencyMsTotal);
      lines.push("webnestdev_provider_latency_ms_count" + labels + " " + item.outcomes.ok);
    }
    lines.push("# HELP webnestdev_provider_refusals_total Отказы маршрута по распознанной причине.");
    lines.push("# TYPE webnestdev_provider_refusals_total counter");
    for (const item of stats) {
      for (const [shape, count] of Object.entries(item.refusals)) {
        if (!count) continue;
        lines.push(
          "webnestdev_provider_refusals_total{route=\"" + label(item.route) + "\",model=\"" + label(item.model) +
            "\",shape=\"" + label(shape) + "\"} " + count,
        );
      }
    }
  }
  if (runFailures.size) {
    lines.push("# HELP webnestdev_agent_run_failures_total Запуски агента, закончившиеся ошибкой, по коду.");
    lines.push("# TYPE webnestdev_agent_run_failures_total counter");
    for (const [code, count] of runFailures) {
      lines.push("webnestdev_agent_run_failures_total{code=\"" + label(code) + "\"} " + count);
    }
  }
  if (contextTrims.size) {
    lines.push("# HELP webnestdev_context_trim_total Срезы контекста на шаге, по причине.");
    lines.push("# TYPE webnestdev_context_trim_total counter");
    for (const [reason, count] of contextTrims) {
      lines.push("webnestdev_context_trim_total{reason=\"" + label(reason) + "\"} " + count);
    }
  }
  if (failovers.size) {
    lines.push("# HELP webnestdev_provider_failovers_total Переключения цепочки после отказа маршрута.");
    lines.push("# TYPE webnestdev_provider_failovers_total counter");
    for (const [route, count] of failovers) {
      lines.push("webnestdev_provider_failovers_total{route=\"" + label(route) + "\"} " + count);
    }
  }
  return lines;
}
