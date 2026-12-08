import test from "node:test";
import assert from "node:assert/strict";
import {
  isValidPromoCodeShape,
  normalizePromoCode,
  promoAppliesToPlan,
  promoCodeHint,
  promoPrice,
  promoRefusal,
  promoStatus,
  type PromoCodeRecord,
} from "./promo-rules.js";
import { signPromoToken, verifyPromoToken, type PromoTokenPayload } from "./promo-token.js";

/**
 * Правила промокодов проверяются без базы: срок, лимиты, тариф и математика должны совпадать
 * в предпросмотре, счёте и админке, иначе цена на витрине разойдётся с чеком.
 */

const now = new Date("2026-12-08T12:00:00Z");

function code(overrides: Partial<PromoCodeRecord> = {}): PromoCodeRecord {
  return {
    id: "code-1",
    codeHash: "hash",
    codeHint: "NES…26",
    label: "Тест",
    discountPercent: 20,
    plans: [],
    startsAt: null,
    endsAt: null,
    maxRedemptions: 0,
    maxPerUser: 1,
    enabled: true,
    deletedAt: null,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    ...overrides,
  };
}

function usage(overrides: Partial<{ applied: number; reserved: number; usedByUser: number }> = {}) {
  return { applied: 0, reserved: 0, usedByUser: 0, ...overrides };
}

test("код нормализуется и маскируется так, чтобы его нельзя было восстановить из списка", () => {
  assert.equal(normalizePromoCode("  nest-2026 "), "NEST2026");
  assert.equal(normalizePromoCode("SALE_20"), "SALE20");
  assert.equal(isValidPromoCodeShape("NEST2026"), true);
  assert.equal(isValidPromoCodeShape("ПРОМО"), false);
  assert.equal(isValidPromoCodeShape("AB"), false);
  assert.equal(isValidPromoCodeShape("A".repeat(65)), false);
  assert.notEqual(promoCodeHint("NEST2026"), "NEST2026");
  assert.equal(promoCodeHint("ABC"), "A…C");
});

test("статус учитывает даты, включение и лимиты", () => {
  assert.equal(promoStatus(code(), usage(), now), "active");
  assert.equal(promoStatus(code({ startsAt: "2026-12-09T00:00:00Z" }), usage(), now), "scheduled");
  assert.equal(promoStatus(code({ endsAt: "2026-12-07T23:59:59Z" }), usage(), now), "expired");
  assert.equal(promoStatus(code({ enabled: false }), usage(), now), "disabled");
  assert.equal(promoStatus(code({ deletedAt: now.toISOString() }), usage(), now), "deleted");
  assert.equal(promoStatus(code({ maxRedemptions: 2 }), usage({ applied: 1, reserved: 1 }), now), "used_up");
  // Испорченная дата окончания закрывает код, а не делает скидку бессрочной.
  assert.equal(promoStatus(code({ endsAt: "не дата" }), usage(), now), "disabled");
});

test("отказ объясняет лимит на аккаунт, тариф и исчерпание, но не принимает код вне срока", () => {
  assert.equal(promoRefusal(code(), "pro", usage(), now), null);
  assert.equal(promoRefusal(code(), "team", usage({ usedByUser: 1 }), now), "user_limit");
  assert.equal(promoRefusal(code({ plans: ["pro"] }), "team", usage(), now), "plan");
  assert.equal(promoRefusal(code({ maxRedemptions: 1 }), "pro", usage({ applied: 1 }), now), "sold_out");
  assert.equal(promoRefusal(code({ startsAt: "2027-01-01T00:00:00Z" }), "pro", usage(), now), "not_started");
  assert.equal(promoRefusal(code({ endsAt: "2026-01-01T00:00:00Z" }), "pro", usage(), now), "expired");
  assert.equal(promoRefusal(code({ deletedAt: now.toISOString() }), "pro", usage(), now), "deleted");
  assert.equal(promoAppliesToPlan(code(), "free"), false);
});

test("скидка промокода не складывается со скидкой тарифа и не уводит цену ниже 1 ₽", () => {
  const both = promoPrice({ baseAmount: 1000, planDiscountPercent: 30, promoDiscountPercent: 10 });
  assert.equal(both.amount, 700);
  assert.equal(both.effectiveDiscountPercent, 30);
  assert.equal(promoPrice({ baseAmount: 1000, planDiscountPercent: 10, promoDiscountPercent: 50 }).amount, 500);
  assert.equal(promoPrice({ baseAmount: 100, planDiscountPercent: 0, promoDiscountPercent: 90 }).amount, 10);
  assert.equal(promoPrice({ baseAmount: 1, planDiscountPercent: 0, promoDiscountPercent: 90 }).amount, 1);
});

test("токен предпросмотра нельзя подделать, продлить или переиспользовать чужому аккаунту", () => {
  const payload: PromoTokenPayload = {
    v: 1,
    codeId: "code-1",
    plan: "pro",
    discountPercent: 20,
    userId: "user-1",
    exp: Math.floor(now.getTime() / 1000) + 60,
  };
  const token = signPromoToken(payload, "secret");
  assert.deepEqual(verifyPromoToken(token, "secret", now.getTime()), payload);
  assert.equal(verifyPromoToken(token, "other-secret", now.getTime()), null);
  assert.equal(verifyPromoToken(token, "secret", now.getTime() + 120_000), null);
  const tampered = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
  assert.equal(verifyPromoToken(tampered, "secret", now.getTime()), null);
  const [body, signature] = token.split(".");
  const changed = Buffer.from(JSON.stringify({ ...payload, discountPercent: 90 }), "utf8").toString("base64url");
  assert.equal(verifyPromoToken(changed + "." + signature, "secret", now.getTime()), null);
  assert.ok(body && signature);
});
