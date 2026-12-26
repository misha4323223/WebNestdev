/**
 * Чистая логика страницы статуса: общее состояние по двум проверкам, доступность за сутки
 * и столбики по часам. Хранится только в браузере посетителя, поэтому подписи на странице
 * честно говорят «по проверкам этого браузера», а не выдают это за общую статистику сервиса.
 */

export type StatusLevel = "checking" | "ok" | "degraded" | "down";
export type ProbeResult = { ok: boolean; ms: number | null };
export type StatusCheck = { at: number; health: ProbeResult; ready: ProbeResult };
export type HistoryBarState = "ok" | "degraded" | "down" | "none";
export type HistoryBar = { from: number; state: HistoryBarState };

export const HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const HISTORY_MAX_CHECKS = 600;

export function overallLevel(health: ProbeResult | null, ready: ProbeResult | null): StatusLevel {
  if (!health) return "checking";
  if (!health.ok) return "down";
  if (!ready) return "checking";
  return ready.ok ? "ok" : "degraded";
}

function validProbe(value: unknown): value is ProbeResult {
  if (!value || typeof value !== "object") return false;
  const probe = value as { ok?: unknown; ms?: unknown };
  return typeof probe.ok === "boolean" && (probe.ms === null || (typeof probe.ms === "number" && Number.isFinite(probe.ms)));
}

/** Разбор того, что лежит в localStorage: битые и старые записи не должны ломать страницу. */
export function parseHistory(raw: string | null, now = Date.now()): StatusCheck[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return trimHistory(
    parsed.filter((item): item is StatusCheck => {
      if (!item || typeof item !== "object") return false;
      const check = item as { at?: unknown; health?: unknown; ready?: unknown };
      return typeof check.at === "number" && Number.isFinite(check.at) && validProbe(check.health) && validProbe(check.ready);
    }),
    now,
  );
}

export function trimHistory(list: StatusCheck[], now = Date.now()): StatusCheck[] {
  const min = now - HISTORY_WINDOW_MS;
  return list
    .filter(item => item.at >= min && item.at <= now + 60_000)
    .sort((left, right) => left.at - right.at)
    .slice(-HISTORY_MAX_CHECKS);
}

export function checkLevel(check: StatusCheck): StatusLevel {
  return overallLevel(check.health, check.ready);
}

/** Доступность в процентах по проверкам за сутки; без проверок — null, а не ложные 100 %. */
export function uptimePercent(list: StatusCheck[], key: "health" | "ready"): number | null {
  if (!list.length) return null;
  const ok = list.filter(item => item[key].ok).length;
  return Math.round((ok / list.length) * 1000) / 10;
}

const BAR_RANK: Record<HistoryBarState, number> = { none: 0, ok: 1, degraded: 2, down: 3 };

/** 24 столбика по часам UTC: в часе показывает худшее состояние из проверок этого часа. */
export function historyBars(list: StatusCheck[], now = Date.now()): HistoryBar[] {
  const endHour = Math.floor(now / 3_600_000) * 3_600_000;
  const bars: HistoryBar[] = [];
  for (let index = 23; index >= 0; index -= 1) {
    const from = endHour - index * 3_600_000;
    const to = from + 3_600_000;
    let state: HistoryBarState = "none";
    for (const check of list) {
      if (check.at < from || check.at >= to) continue;
      const level = checkLevel(check);
      if (level === "checking") continue;
      if (BAR_RANK[level] > BAR_RANK[state]) state = level;
    }
    bars.push({ from, state });
  }
  return bars;
}

export function formatLatency(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 1000) return Math.round(ms) + " мс";
  return (Math.round(ms / 100) / 10).toFixed(1).replace(".", ",") + " с";
}
