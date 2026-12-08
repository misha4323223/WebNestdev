import { createHmac, timingSafeEqual } from "node:crypto";
import { isPromoPlan, PROMO_MAX_DISCOUNT_PERCENT, PROMO_MIN_DISCOUNT_PERCENT, type PromoPlanId } from "./promo-rules.js";

/**
 * Токен предпросмотра промокода.
 *
 * Предпросмотр отвечает «код действует, вот цена», но счёт нельзя делать по ответу браузера:
 * между предпросмотром и оплатой код могут отключить, лимит — исчерпать, а цену тарифа —
 * изменить. Поэтому в токен кладутся только идентификатор кода, тариф, процент и срок, а счёт
 * всё равно перечитывает код из хранилища и заново считает сумму от текущей цены.
 *
 * Подпись HMAC делает токен неподделываемым: без секрета нельзя ни назвать чужой код, ни
 * поднять процент, ни продлить срок. Токен привязан к аккаунту, поэтому пересылка ссылки
 * другому человеку ничего не даёт.
 */

export type PromoTokenPayload = {
  v: 1;
  codeId: string;
  plan: PromoPlanId;
  discountPercent: number;
  userId: string;
  /** Unix-время в секундах. */
  exp: number;
};

function signature(body: string, secret: string) {
  return createHmac("sha256", secret).update(body, "utf8").digest("base64url");
}

export function signPromoToken(payload: PromoTokenPayload, secret: string) {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return body + "." + signature(body, secret);
}

function payloadFrom(value: unknown): PromoTokenPayload | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== 1) return null;
  if (typeof raw.codeId !== "string" || !raw.codeId || raw.codeId.length > 64) return null;
  if (typeof raw.userId !== "string" || !raw.userId || raw.userId.length > 200) return null;
  if (typeof raw.plan !== "string" || !isPromoPlan(raw.plan)) return null;
  if (typeof raw.discountPercent !== "number" || !Number.isInteger(raw.discountPercent)) return null;
  if (raw.discountPercent < PROMO_MIN_DISCOUNT_PERCENT || raw.discountPercent > PROMO_MAX_DISCOUNT_PERCENT) return null;
  if (typeof raw.exp !== "number" || !Number.isFinite(raw.exp)) return null;
  return {
    v: 1,
    codeId: raw.codeId,
    plan: raw.plan,
    discountPercent: raw.discountPercent,
    userId: raw.userId,
    exp: raw.exp,
  };
}

export function verifyPromoToken(token: string, secret: string, nowMs = Date.now()): PromoTokenPayload | null {
  const raw = token.trim();
  const dot = raw.indexOf(".");
  if (dot <= 0 || dot === raw.length - 1 || raw.indexOf(".", dot + 1) !== -1) return null;
  const body = raw.slice(0, dot);
  const received = raw.slice(dot + 1);
  const expected = signature(body, secret);
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(received, "utf8");
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const payload = payloadFrom(parsed);
  if (!payload) return null;
  if (payload.exp * 1000 <= nowMs) return null;
  return payload;
}
