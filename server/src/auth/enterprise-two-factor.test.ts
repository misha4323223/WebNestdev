import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Обязательный второй фактор для «Интерпрайза»: правила входа и проверки сессии.
 */
process.env.WEBNESTDEV_STORAGE = "json";
process.env.NODE_ENV = "test";
process.env.WEBNESTDEV_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
process.env.PLATFORM_URL = "https://nestdev.test";
const root = await mkdtemp(path.join(tmpdir(), "enterprise-2fa-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const { createUser } = await import("./auth-store.js");
const { grantSubscription } = await import("../billing/store.js");
const { saveUserTotp } = await import("./user-totp-store.js");
const { verifyLoginChallenge } = await import("./user-totp.js");
const {
  enterpriseBlocksPasswordlessLogin,
  enterpriseSessionNeedsTwoFactor,
  loginFactorStep,
  planRequiresTwoFactor,
} = await import("./enterprise-two-factor.js");

test.after(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Секрет из RFC 6238: для проверки включённого TOTP достаточно флага enabled. */
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const now = new Date();

async function enableTotp(userId: string) {
  await saveUserTotp({
    userId,
    pendingSecret: "",
    secret: RFC_SECRET,
    enabled: true,
    recoveryHashes: [],
    lastStep: 0,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  });
}

test("второй фактор обязателен только на «Интерпрайзе»", () => {
  assert.equal(planRequiresTwoFactor("enterprise"), true);
  assert.equal(planRequiresTwoFactor("free"), false);
  assert.equal(planRequiresTwoFactor("pro"), false);
  assert.equal(planRequiresTwoFactor("team"), false);
});

test("«Интерпрайз» без TOTP получает челлендж на настройку, а не сессию", async () => {
  const user = await createUser("enterprise-setup@example.test", "password-123");
  const before = await loginFactorStep(user.id);
  assert.equal(before.kind, "session", "на «Старте» второй фактор не нужен");
  assert.equal(await enterpriseSessionNeedsTwoFactor(user.id), false);
  assert.equal(await enterpriseBlocksPasswordlessLogin(user.id), false);

  await grantSubscription({ userId: user.id, plan: "enterprise", months: 12, now });
  const step = await loginFactorStep(user.id);
  assert.equal(step.kind, "setup");
  if (step.kind !== "setup") return;
  assert.equal(verifyLoginChallenge(step.challenge, now.getTime() + 1000), user.id);
  assert.equal(await enterpriseSessionNeedsTwoFactor(user.id), true, "старая сессия без TOTP не действует");
  assert.equal(await enterpriseBlocksPasswordlessLogin(user.id), true, "Яндекс ID, VK ID и телефон закрыты");
});

test("«Интерпрайз» с включённым TOTP входит по коду, а OAuth и телефон по-прежнему закрыты", async () => {
  const user = await createUser("enterprise-code@example.test", "password-123");
  await enableTotp(user.id);
  await grantSubscription({ userId: user.id, plan: "enterprise", months: 1, now });

  const step = await loginFactorStep(user.id);
  assert.equal(step.kind, "code");
  if (step.kind !== "code") return;
  assert.equal(verifyLoginChallenge(step.challenge, now.getTime() + 1000), user.id);
  assert.equal(await enterpriseSessionNeedsTwoFactor(user.id), false, "с TOTP сессия разрешена");
  assert.equal(await enterpriseBlocksPasswordlessLogin(user.id), true, "OAuth не заменяет код");
});

test("на других тарифах включённый TOTP тоже просит код", async () => {
  const user = await createUser("pro-code@example.test", "password-123");
  await enableTotp(user.id);
  await grantSubscription({ userId: user.id, plan: "pro", months: 1, now });
  const step = await loginFactorStep(user.id);
  assert.equal(step.kind, "code");
});

test("вход в «Интерпрайз»: пароль → настройка TOTP → сессия, затем только код", async (t) => {
  const user = await createUser("enterprise-login@example.test", "password-123");
  await grantSubscription({ userId: user.id, plan: "enterprise", months: 1, now });

  const Fastify = (await import("fastify")).default;
  const cookie = (await import("@fastify/cookie")).default;
  const { registerAuthRoutes } = await import("../routes/auth.js");
  const { registerEnterpriseTwoFactorRoutes } = await import("./enterprise-two-factor-routes.js");
  const { registerUserTotpRoutes } = await import("./user-totp-routes.js");
  const { totp } = await import("../admin/totp.js");
  const { clearAuthRateLimits } = await import("./auth-rate-limit.js");
  await clearAuthRateLimits();

  const app = Fastify();
  t.after(async () => { await app.close(); });
  await app.register(cookie);
  await registerAuthRoutes(app, {});
  await registerEnterpriseTwoFactorRoutes(app);
  await registerUserTotpRoutes(app);
  await app.ready();
  const origin = "https://nestdev.test";

  const login1 = await app.inject({
    method: "POST", url: "/api/auth/login", headers: { origin }, payload: { email: user.email, password: "password-123" },
  });
  assert.equal(login1.statusCode, 200);
  assert.equal(login1.headers["set-cookie"], undefined, "сессия не выдана до настройки TOTP");
  const pending = login1.json() as { twoFactorSetupRequired?: boolean; challenge?: string };
  assert.equal(pending.twoFactorSetupRequired, true);
  assert.ok(pending.challenge);

  const setup = await app.inject({
    method: "POST", url: "/api/auth/login/2fa/setup", headers: { origin }, payload: { challenge: pending.challenge },
  });
  assert.equal(setup.statusCode, 200);
  const { secret } = setup.json() as { secret: string };
  assert.ok(secret);
  assert.equal(setup.headers["set-cookie"], undefined, "до подтверждения кода сессии нет");

  const enable = await app.inject({
    method: "POST", url: "/api/auth/login/2fa/enable", headers: { origin },
    payload: { challenge: pending.challenge, code: totp(secret, Date.now()) },
  });
  assert.equal(enable.statusCode, 200);
  assert.ok((enable.json() as { recoveryCodes: string[] }).recoveryCodes.length > 0);
  const rawCookie = enable.headers["set-cookie"];
  const cookieHeader = Array.isArray(rawCookie) ? rawCookie[0] : rawCookie;
  assert.equal(typeof cookieHeader, "string", "после включения TOTP выдаётся сессия");
  const sessionCookie = (cookieHeader as string).split(";")[0];

  const status = await app.inject({ method: "GET", url: "/api/account/2fa", headers: { cookie: sessionCookie } });
  assert.equal(status.statusCode, 200);
  assert.equal(status.json().required, true);
  assert.equal(status.json().enabled, true);
  const disable = await app.inject({
    method: "POST", url: "/api/account/2fa/disable", headers: { origin, cookie: sessionCookie }, payload: { code: "000000" },
  });
  assert.equal(disable.statusCode, 403, "на «Интерпрайзе» TOTP отключить нельзя");
  assert.equal(disable.json().code, "TWO_FACTOR_REQUIRED");

  const login2 = await app.inject({
    method: "POST", url: "/api/auth/login", headers: { origin }, payload: { email: user.email, password: "password-123" },
  });
  assert.equal(login2.statusCode, 200);
  assert.equal(login2.headers["set-cookie"], undefined, "повторный вход без кода сессии не даёт");
  const second = login2.json() as { twoFactorRequired?: boolean; challenge?: string };
  assert.equal(second.twoFactorRequired, true);
  assert.ok(second.challenge);

  const codeLogin = await app.inject({
    method: "POST", url: "/api/auth/login/2fa", headers: { origin },
    payload: { challenge: second.challenge, code: totp(secret, Date.now() + 30_000) },
  });
  assert.equal(codeLogin.statusCode, 200);
  assert.equal(typeof codeLogin.headers["set-cookie"], "string", "вход по коду открывает сессию");
});
