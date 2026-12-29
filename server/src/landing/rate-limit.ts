/**
 * Ограничение частоты отметок о заходе на главную с одного IP. Маршрут публичный и без входа,
 * поэтому у него свой короткий предел: 30 отметок за 10 минут. Счётчик живёт в памяти процесса,
 * как у жалоб и обращений поддержки.
 */

export const LANDING_VISIT_RATE_LIMIT = {
  max: 30,
  windowMs: 10 * 60_000,
} as const;

export type VisitRateDecision = { allowed: true } | { allowed: false; retryAfterMs: number };

export function createVisitRateLimiter(options: { max: number; windowMs: number } = LANDING_VISIT_RATE_LIMIT) {
  const hits = new Map<string, number[]>();
  return {
    check(key: string, now = Date.now()): VisitRateDecision {
      if (hits.size > 5_000) {
        for (const [entry, times] of hits) {
          if (!times.some(time => now - time < options.windowMs)) hits.delete(entry);
        }
      }
      const recent = (hits.get(key) ?? []).filter(time => now - time < options.windowMs);
      if (recent.length >= options.max) {
        hits.set(key, recent);
        return { allowed: false, retryAfterMs: Math.max(0, recent[0]! + options.windowMs - now) };
      }
      recent.push(now);
      hits.set(key, recent);
      return { allowed: true };
    },
    reset() {
      hits.clear();
    },
  };
}

export const landingVisitRateLimiter = createVisitRateLimiter();
