/**
 * Ограничение частоты жалоб с одного IP. Общий лимит API щедрый (сотни запросов в минуту),
 * а публичная форма без входа — удобная цель для спама, поэтому у неё свой короткий предел:
 * 5 жалоб за 10 минут. Счётчик живёт в памяти процесса, как у обращений поддержки: при
 * перезапуске он обнуляется, и это приемлемо для антиспама.
 */

export const ABUSE_COMPLAINT_RATE_LIMIT = {
  max: 5,
  windowMs: 10 * 60_000,
} as const;

export type ComplaintRateDecision = { allowed: true } | { allowed: false; retryAfterMs: number };

export function createComplaintRateLimiter(options: { max: number; windowMs: number } = ABUSE_COMPLAINT_RATE_LIMIT) {
  const hits = new Map<string, number[]>();
  return {
    check(key: string, now = Date.now()): ComplaintRateDecision {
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

export const complaintRateLimiter = createComplaintRateLimiter();
