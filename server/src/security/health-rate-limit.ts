import { consumeRateLimit, type RateLimitVerdict } from "../storage/rate-limit-store.js";
import { normalizeAddress, rateLimitAddress } from "./client-ip.js";

/**
 * Public `/api/health` limit: 30 requests a minute per address.
 * The route is skipped by the general API limiter so monitoring and the status
 * page always get an answer; without its own window an attacker could still
 * flood it. Internal (loopback) checks do not use this counter.
 */
export const PUBLIC_HEALTH_RATE_LIMIT = { limit: 30, windowMs: 60_000 } as const;

export type PublicHealthConsume = (
  key: string,
  limit: number,
  windowMs: number,
) => Promise<RateLimitVerdict>;

export async function checkPublicHealthRateLimit(
  ip: string,
  options: { limit: number; windowMs: number } = PUBLIC_HEALTH_RATE_LIMIT,
  consume: PublicHealthConsume = consumeRateLimit,
): Promise<RateLimitVerdict> {
  try {
    // CGNAT-диапазон не сворачиваем в один ключ: иначе все абоненты оператора делили бы 30 запросов в минуту.
    const network = rateLimitAddress(ip);
    const key = network.cgnat ? normalizeAddress(ip) : network.key;
    return await consume("public-health:" + key, options.limit, options.windowMs);
  } catch (error) {
    // Health must answer even when the counter store is down; the limit guards
    // against a flood and must not turn into an outage.
    console.warn(
      "[health] счётчик частоты недоступен, проверка пропущена: " +
        (error instanceof Error ? error.message : String(error)),
    );
    return { allowed: true, retryAfter: 0 };
  }
}
