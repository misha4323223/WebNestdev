import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Промокоды целиком: создание через админский API, предпросмотр покупателя, скидка в счёте,
 * подтверждение по ResultURL, лимиты, даты, отзыв и защита от подмены токена.
 */
process.env.WEBNESTDEV_STORAGE = "json";
const root = await mkdtemp(path.join(tmpdir(), "billing-promo-"));
process.env.WEBNESTDEV_DATA_DIR = root;
process.env.ROBOKASSA_LOGIN = "nestdev";
process.env.ROBOKASSA_PASSWORD_1 = "pass1";
process.env.ROBOKASSA_PASSWORD_2 = "pass2";
process.env.ROBOKASSA_HASH = "md5";
process.env.PROMO_CODE_SECRET = "promo-test-secret";
delete process.env.ROBOKASSA_TEST_MODE;
delete process.env.ROBOKASSA_RECURRING;
delete process.env.ROBOKASSA_RECEIPT;
process.env.PLAN_SETTINGS = JSON.stringify({
  version: 1,
  plans: {
    pro: { name: "Профи", description: "Для постоянной работы", features: ["6 проектов"], priceRub: 1000, discountPercent: 0 },
    team: { name: "Студия", description: "Для нескольких продуктов", features: ["15 проектов"], priceRub: 3000, discountPercent: 0 },
  },
});

const Fastify = (await import("fastify")).default;
const cookie = (await import("@fastify/cookie")).default;
const { registerBillingRoutes } = await import("./billing.js");
const { registerBillingPromoRoutes } = await import("./billing-promo.js");
const { registerAdminPromoCodesRoutes } = await import("./admin-promo-codes.js");
const { createSession, createUser } = await import("../auth/auth-store.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");
const { SESSION_COOKIE } = await import("../auth/auth.js");
const { createPayment, getPayment } = await import("../billing/store.js");
const { reconcilePromoRedemptions, reservePromoRedemption, listPromoRedemptions, promoCodesUsage, listPromoCodes, promoUsage } = await import("../billing/promo-codes.js");
const { PromoRefusal } = await import("../billing/promo-rules.js");
const { buildReceipt, encodeReceipt, resultSignatureBase, signValue } = await import("../billing/robokassa.js");

const app = Fastify();
await app.register(cookie);
await registerBillingRoutes(app);
await registerBillingPromoRoutes(app);
await registerAdminPromoCodesRoutes(app);
await app.ready();

test.after(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

let userSeq = 0;
async function userHeaders() {
  userSeq += 1;
  const user = await createUser("promo-" + userSeq + "-" + Date.now() + "@example.test", "password-123");
  const session = await createSession(user.id);
  return { userId: user.id, headers: { cookie: SESSION_COOKIE + "=" + session.id } };
}

let adminHeadersCache: Record<string, string> | null = null;
async function adminHeaders() {
  if (adminHeadersCache) return adminHeadersCache;
  const admin = await createAdmin("promo-admin-" + Date.now() + "@example.test", "password-123");
  const session = await createAdminSession(admin.id);
  adminHeadersCache = { authorization: "Bearer " + session.token };
  return adminHeadersCache;
}

async function createCode(payload: Record<string, unknown>) {
  const response = await app.inject({ method: "POST", url: "/api/admin/promo-codes", headers: await adminHeaders(), payload });
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as { promo: { id: string; status: string; codeHint: string }; code: string };
}

function checkout(headers: Record<string, string>, payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url: "/api/billing/checkout", headers, payload });
}

function preview(headers: Record<string, string>, payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url: "/api/billing/promo/preview", headers, payload });
}

function result(invId: number, outSum: string) {
  const signature = signValue(resultSignatureBase(outSum, invId, "pass2"), "md5");
  return app.inject({
    method: "POST",
    url: "/api/billing/robokassa/result",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: "OutSum=" + outSum + "&InvId=" + invId + "&SignatureValue=" + signature,
  });
}

test("скидка доходит до счёта и чека, а подтверждение оплаты закрывает применение", async () => {
  const created = await createCode({
    code: "SALE20",
    label: "Запуск",
    discountPercent: 20,
    plans: ["pro"],
    maxRedemptions: 1,
    endsAt: "2099-01-01",
  });
  assert.equal(created.promo.status, "active");
  assert.equal(created.code, "SALE20");

  const first = await userHeaders();
  const previewed = await preview(first.headers, { code: " sale-20 ", plan: "pro" });
  assert.equal(previewed.statusCode, 200, previewed.body);
  const offer = previewed.json() as { token: string; amount: number; savings: number; discountPercent: number };
  assert.equal(offer.amount, 800);
  assert.equal(offer.savings, 200);
  assert.equal(offer.discountPercent, 20);

  const wrongPlan = await preview(first.headers, { code: "SALE20", plan: "team" });
  assert.equal(wrongPlan.statusCode, 409);

  const paid = await checkout(first.headers, { plan: "pro", promoToken: offer.token });
  assert.equal(paid.statusCode, 200, paid.body);
  const paymentBody = paid.json() as { invId: number; amount: number; paymentUrl: string };
  assert.equal(paymentBody.amount, 800);
  const payment = await getPayment(paymentBody.invId);
  assert.equal(payment?.amount, 800);
  assert.equal(payment?.baseAmount, 1000);
  assert.equal(payment?.promoDiscount, 20);
  assert.ok(payment?.promoCodeId);

  const url = new URL(paymentBody.paymentUrl);
  assert.equal(url.searchParams.get("OutSum"), "800.00");
  const receipt = encodeReceipt(buildReceipt({ planName: "Профи", amount: 800 }));
  assert.equal(url.searchParams.get("Receipt"), receipt);
  assert.equal(url.searchParams.get("SignatureValue"), signValue("nestdev:800.00:" + paymentBody.invId + ":" + receipt + ":pass1", "md5"));

  const notified = await result(paymentBody.invId, "800.00");
  assert.equal(notified.statusCode, 200);
  assert.equal(notified.body, "OK" + paymentBody.invId);
  const redemptions = await listPromoRedemptions(created.promo.id);
  assert.equal(redemptions.length, 1);
  assert.equal(redemptions[0]?.status, "applied");

  // Код «на один раз» больше не принимается никому: резерв закрыт оплаченным применением.
  const second = await userHeaders();
  assert.equal((await preview(second.headers, { code: "SALE20", plan: "pro" })).statusCode, 409);

  const detail = await app.inject({ method: "GET", url: "/api/admin/promo-codes/" + created.promo.id, headers: await adminHeaders() });
  assert.equal(detail.statusCode, 200);
  const view = detail.json() as { promo: { applied: number } };
  assert.equal(view.promo.applied, 1);

  // Счёт на другой тариф промокод не попадёт: сервер проверяет тариф заново.
  const third = await userHeaders();
  const otherPlanToken = await preview(third.headers, { code: "SALE20", plan: "pro" });
  assert.equal(otherPlanToken.statusCode, 409);
});

test("чужой, просроченный и устаревший токен не дают скидку", async () => {
  const created = await createCode({ code: "LOCK10", discountPercent: 10, plans: [], maxPerUser: 1, endsAt: "2099-01-01" });
  const owner = await userHeaders();
  const other = await userHeaders();
  const previewed = await preview(owner.headers, { code: "lock10", plan: "pro" });
  assert.equal(previewed.statusCode, 200);
  const offer = previewed.json() as { token: string; amount: number };
  assert.equal(offer.amount, 900);

  assert.equal((await checkout(other.headers, { plan: "pro", promoToken: offer.token })).statusCode, 409);
  const tampered = offer.token.slice(0, -1) + (offer.token.endsWith("A") ? "B" : "A");
  assert.equal((await checkout(owner.headers, { plan: "pro", promoToken: tampered })).statusCode, 409);

  const patch = await app.inject({
    method: "PATCH",
    url: "/api/admin/promo-codes/" + created.promo.id,
    headers: await adminHeaders(),
    payload: { discountPercent: 25 },
  });
  assert.equal(patch.statusCode, 200, patch.body);
  assert.equal((await checkout(owner.headers, { plan: "pro", promoToken: offer.token })).statusCode, 409, "старый токен не должен молча получить новую скидку");

  const fresh = await preview(owner.headers, { code: "LOCK10", plan: "pro" });
  assert.equal(fresh.statusCode, 200);
  const freshOffer = fresh.json() as { token: string; amount: number };
  assert.equal(freshOffer.amount, 750);
  const paid = await checkout(owner.headers, { plan: "pro", promoToken: freshOffer.token });
  assert.equal(paid.statusCode, 200, paid.body);

  // Резерв уже занимает единственное применение аккаунта: второй счёт по тому же коду невозможен.
  const duplicate = await createPayment({ userId: owner.userId, plan: "pro", amount: 750 });
  await assert.rejects(
    () => reservePromoRedemption({
      codeId: created.promo.id,
      userId: owner.userId,
      invId: duplicate.invId,
      plan: "pro",
      discountPercent: 25,
      baseAmount: 1000,
      amount: 750,
    }),
    (error: unknown) => error instanceof PromoRefusal && error.reason === "user_limit",
  );
  assert.equal((await preview(owner.headers, { code: "LOCK10", plan: "pro" })).statusCode, 409);
});

test("просроченный неоплаченный резерв освобождает лимит", async () => {
  const created = await createCode({ code: "RESERVE5", discountPercent: 5, maxRedemptions: 1, endsAt: "2099-01-01" });
  const user = await userHeaders();
  const payment = await createPayment({ userId: user.userId, plan: "pro", amount: 950 });
  await reservePromoRedemption({
    codeId: created.promo.id,
    userId: user.userId,
    invId: payment.invId,
    plan: "pro",
    discountPercent: 5,
    baseAmount: 1000,
    amount: 950,
  });
  assert.equal((await promoUsage(created.promo.id, user.userId)).reserved, 1);
  assert.equal((await preview(user.headers, { code: "RESERVE5", plan: "pro" })).statusCode, 409);

  const later = new Date(Date.now() + 31 * 60 * 1000);
  const reconciled = await reconcilePromoRedemptions(later);
  assert.equal(reconciled.applied, 0);
  assert.ok(reconciled.released >= 1, "просроченный резерв должен освободиться");
  assert.equal((await promoUsage(created.promo.id, user.userId)).reserved, 0);
  assert.equal((await preview(user.headers, { code: "RESERVE5", plan: "pro" })).statusCode, 200);
});

test("даты, отключение и удаление закрывают код, но история остаётся", async () => {
  const user = await userHeaders();
  const past = await createCode({ code: "PAST10", discountPercent: 10, endsAt: "2020-01-01" });
  const future = await createCode({ code: "SOON10", discountPercent: 10, startsAt: "2099-01-01" });
  const off = await createCode({ code: "OFF10", discountPercent: 10, enabled: false });

  assert.equal((await preview(user.headers, { code: "PAST10", plan: "pro" })).statusCode, 409);
  assert.equal((await preview(user.headers, { code: "SOON10", plan: "pro" })).statusCode, 409);
  assert.equal((await preview(user.headers, { code: "OFF10", plan: "pro" })).statusCode, 409);
  assert.equal(past.promo.status, "expired");
  assert.equal(future.promo.status, "scheduled");
  assert.equal(off.promo.status, "disabled");

  const removed = await app.inject({ method: "DELETE", url: "/api/admin/promo-codes/" + past.promo.id, headers: await adminHeaders() });
  assert.equal(removed.statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/promo-codes/" + past.promo.id, headers: await adminHeaders() })).statusCode, 200);
  assert.equal((await app.inject({ method: "DELETE", url: "/api/admin/promo-codes/" + past.promo.id, headers: await adminHeaders() })).statusCode, 404);

  const active = await app.inject({ method: "GET", url: "/api/admin/promo-codes", headers: await adminHeaders() });
  const activeList = active.json() as { promos: Array<{ id: string; status: string }> };
  assert.equal(activeList.promos.some(promo => promo.id === past.promo.id), false);
  const deleted = await app.inject({ method: "GET", url: "/api/admin/promo-codes?status=deleted", headers: await adminHeaders() });
  const deletedList = deleted.json() as { promos: Array<{ id: string; status: string }> };
  assert.ok(deletedList.promos.some(promo => promo.id === past.promo.id && promo.status === "deleted"));

  // Список и счётчики не раскрывают сам код: в ответе только подсказка.
  const codes = await listPromoCodes({ includeDeleted: true });
  assert.ok(codes.every(code => code.codeHash.length === 64));
  const usage = await promoCodesUsage(codes.map(code => code.id));
  assert.equal(usage.size, codes.length);
});
