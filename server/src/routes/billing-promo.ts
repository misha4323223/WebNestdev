import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireUser } from "../auth/auth.js";
import { isSameOriginRequest, sameOriginRefusal } from "../security/same-origin.js";
import { consumeRateLimit } from "../storage/rate-limit-store.js";
import { planBasePriceRub, planDiscountPercent, planPriceRub } from "../billing/robokassa.js";
import { promoByCode, promoReady, promoSecret, promoUsage } from "../billing/promo-codes.js";
import { promoPrice, promoRefusal } from "../billing/promo-rules.js";
import { signPromoToken } from "../billing/promo-token.js";

/**
 * Предпросмотр промокода для покупателя.
 *
 * Это единственная дверь, где вводится сам код. Она отвечает суммой и короткоживущим
 * подписанным токеном, но ничего не резервирует: предпросмотр можно повторять, лимиты
 * занимает только созданный счёт. Одинаковый ответ на неизвестный, отключённый и исчерпанный
 * код не даёт перебирать существующие коды по тексту ошибки.
 *
 * Частота ограничена по аккаунту, а не только общим лимитом API: подбор кода с одного
 * аккаунта не должен превращаться в бесконечную серию запросов.
 */

const PREVIEW_LIMIT = 12;
const PREVIEW_WINDOW_MS = 10 * 60 * 1000;
const TOKEN_TTL_SECONDS = 15 * 60;
const GENERIC_REFUSAL = "Промокод не подошёл или уже не действует";

const previewSchema = z.object({
  code: z.string().trim().min(1, "Введите промокод").max(64, "Слишком длинный промокод"),
  plan: z.enum(["pro", "team"]),
}).strict();

/** Та же проверка Origin, что у остальных денежных POST: в разработке панель ходит через прокси. */
function crossSiteRefused(request: FastifyRequest) {
  if (process.env.NODE_ENV !== "production") return false;
  return !isSameOriginRequest(request);
}

export async function registerBillingPromoRoutes(app: FastifyInstance) {
  app.post("/api/billing/promo/preview", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (crossSiteRefused(request)) return reply.code(403).send({ error: sameOriginRefusal() });
    if (!promoReady()) return reply.code(503).send({ error: "Промокоды пока не настроены" });

    const limit = await consumeRateLimit("promo-preview:" + user.id, PREVIEW_LIMIT, PREVIEW_WINDOW_MS);
    if (!limit.allowed) {
      reply.header("Retry-After", String(limit.retryAfter));
      return reply.code(429).send({ error: "Слишком много попыток. Попробуйте через " + limit.retryAfter + " с." });
    }

    const parsed = previewSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Введите промокод" });
    }
    const body = parsed.data;
    const now = new Date();
    const code = await promoByCode(body.code);
    const usage = code ? await promoUsage(code.id, user.id, now) : { applied: 0, reserved: 0, usedByUser: 0 };
    const reason = code ? promoRefusal(code, body.plan, usage, now) : "not_found";
    if (!code || reason) {
      request.log.info({ userId: user.id, plan: body.plan, reason: reason ?? "not_found" }, "billing: промокод не принят");
      return reply.code(409).send({ error: GENERIC_REFUSAL });
    }

    const baseAmount = planBasePriceRub(body.plan);
    const planAmount = planPriceRub(body.plan);
    const priced = promoPrice({
      baseAmount,
      planDiscountPercent: planDiscountPercent(body.plan),
      promoDiscountPercent: code.discountPercent,
    });
    const token = signPromoToken({
      v: 1,
      codeId: code.id,
      plan: body.plan,
      discountPercent: code.discountPercent,
      userId: user.id,
      exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
    }, promoSecret());

    return {
      valid: true,
      codeHint: code.codeHint,
      discountPercent: code.discountPercent,
      effectiveDiscountPercent: priced.effectiveDiscountPercent,
      baseAmount,
      planAmount,
      amount: priced.amount,
      savings: Math.max(0, planAmount - priced.amount),
      token,
      expiresInSeconds: TOKEN_TTL_SECONDS,
    };
  });
}
