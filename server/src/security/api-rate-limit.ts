/**
 * Общий лимит запросов к API на адрес клиента.
 *
 * До этого лимиты были только у входа, SMS и донатов: остальной `/api/*` держался на
 * авторизации и квотах, поэтому неавторизованный флуд с одного адреса занимал воркеры API
 * целиком. Лимит здесь грубый и намеренно щедрый — он не должен мешать обычной панели,
 * агенту и вебхукам; его задача — отсечь лавину, а не считать каждый запрос.
 *
 * `API_RATE_LIMIT_MAX=0` выключает лимит без выкатки. Health, `/api/ready`, `/metrics` и
 * статика не считаются: внешний монитор и загрузка страницы не должны получать 429.
 */

import type { FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";

export const API_RATE_LIMIT_DEFAULTS = {
  max: 1_200,
  windowMs: 60_000,
} as const;

function integer(raw: string | undefined, fallback: number, min: number, max: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

export function apiRateLimitConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    max: integer(env.API_RATE_LIMIT_MAX, API_RATE_LIMIT_DEFAULTS.max, 0, 1_000_000),
    windowMs: integer(env.API_RATE_LIMIT_WINDOW_MS, API_RATE_LIMIT_DEFAULTS.windowMs, 1_000, 3_600_000),
  };
}

/** `true` — запрос не учитывается: статика, health, ready, метрики. */
export function skipsApiRateLimit(url: string): boolean {
  if (!url.startsWith("/api/")) return true;
  return url === "/api/ready" || url.startsWith("/api/health") || url.startsWith("/metrics");
}

export async function registerApiRateLimit(
  app: FastifyInstance,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const { max, windowMs } = apiRateLimitConfig(env);
  if (max === 0) {
    console.log("[security] общий лимит API выключен (API_RATE_LIMIT_MAX=0)");
    return;
  }
  await app.register(rateLimit, {
    global: true,
    max,
    timeWindow: windowMs,
    // Ключ — адрес клиента после trustProxy, а не адрес Caddy: иначе все пользователи
    // делили бы один счётчик.
    keyGenerator: request => request.ip,
    allowList: request => skipsApiRateLimit(request.raw.url ?? ""),
    errorResponseBuilder: (_request, context) => ({
      statusCode: 429,
      error: "Too Many Requests",
      message:
        "Слишком много запросов. Повторите через " +
        Math.max(1, Math.ceil(context.ttl / 1000)) +
        " с.",
      retryAfter: Math.max(1, Math.ceil(context.ttl / 1000)),
    }),
  });
  console.log(
    "[security] лимит API: " + max + " запросов за " + Math.round(windowMs / 1000) + " с на адрес",
  );
}
