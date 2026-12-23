import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Доступ к «Интерпрайзу» по почте: приглашение со ссылкой, активация под своей
 * почтой, отсутствие привязки тарифа, отзыв и гейт «Компаний и отделов».
 */
process.env.WEBNESTDEV_STORAGE = "json";
process.env.NODE_ENV = "test";
process.env.WEBNESTDEV_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
const root = await mkdtemp(path.join(tmpdir(), "enterprise-access-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const { createUser, createSession } = await import("../auth/auth-store.js");
const { accountPlanFor } = await import("../billing/store.js");
const { listNotifications } = await import("../account/notification-store.js");
const {
  EnterpriseAccessError,
  acceptEnterpriseAccess,
  enterpriseAccessStatus,
  hasActiveEnterpriseAccess,
  listEnterpriseAccess,
  revokeEnterpriseAccess,
  sendEnterpriseAccessInvite,
} = await import("./enterprise-access.js");

test.after(async () => {
  await rm(root, { recursive: true, force: true });
});

const actor = { id: "owner-1", email: "owner@example.test", ip: "127.0.0.1" };
const baseUrl = "https://nestdev.ru";

function fakeMailer() {
  const sent: Array<{ to: string; link: string; note?: string }> = [];
  const mailer = async (input: { to: string; link: string; note?: string }) => {
    sent.push(input);
    return { messageId: "mail-" + sent.length };
  };
  return { sent, mailer };
}

test("доступ по почте не меняет тариф: письмо, ссылка, активация и уведомление", async () => {
  const client = await createUser("client@example.test", "password-123");
  const { sent, mailer } = fakeMailer();
  const before = Date.now();
  const result = await sendEnterpriseAccessInvite({ email: " CLIENT@Example.Test ", note: "После согласования", baseUrl, actor, mailer });
  assert.equal(result.ok, true);
  assert.equal(result.item.email, "client@example.test");
  assert.equal(result.item.status, "pending");
  assert.equal(result.item.active, false);
  assert.equal(result.item.note, "После согласования");
  assert.match(result.link, /^https:\/\/nestdev\.ru\/enterprise\?token=/);
  const token = new URL(result.link).searchParams.get("token") ?? "";
  assert.ok(token.length >= 20);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "client@example.test");
  assert.equal(sent[0].link, result.link);
  assert.equal(await accountPlanFor(client.id), "free", "тариф не привязан");
  assert.equal(await hasActiveEnterpriseAccess(client.id, client.email), false);
  assert.ok(Date.parse(result.item.expiresAt) > before);
  assert.ok(!("tokenHash" in (result.item as object)), "хеш токена наружу не отдаётся");

  // Чужая почта не может активировать ссылку.
  const other = await createUser("other@example.test", "password-123");
  await assert.rejects(
    () => acceptEnterpriseAccess({ token, user: { id: other.id, email: other.email } }),
    (error: unknown) => error instanceof EnterpriseAccessError && error.statusCode === 403 && error.code === "EMAIL_MISMATCH",
  );

  const accepted = await acceptEnterpriseAccess({ token, user: { id: client.id, email: client.email } });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.already, false);
  assert.equal(accepted.item.status, "accepted");
  assert.equal(accepted.item.active, true);
  assert.equal(accepted.item.acceptedBy, client.id);
  assert.equal(await accountPlanFor(client.id), "free", "доступ не включает личный тариф");
  assert.deepEqual(await enterpriseAccessStatus(client.id, client.email), { active: true, until: null });

  const notifications = await listNotifications(client.id);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].message, /«Интерпрайзу»/);
  assert.match(notifications[0].message, /счёт/);

  // Ссылка одноразовая: после активации токен стирается, повторное открытие её не находит.
  await assert.rejects(
    () => acceptEnterpriseAccess({ token, user: { id: client.id, email: client.email } }),
    (error: unknown) => error instanceof EnterpriseAccessError && error.code === "INVALID_TOKEN",
  );

  // Повторная выдача уже активному доступу запрещена.
  await assert.rejects(
    () => sendEnterpriseAccessInvite({ email: "client@example.test", baseUrl, actor, mailer }),
    (error: unknown) => error instanceof EnterpriseAccessError && error.statusCode === 409 && error.code === "ALREADY_ACTIVE",
  );
});

test("повторная отправка обновляет ссылку, отзыв закрывает доступ", async () => {
  const client = await createUser("revoke@example.test", "password-123");
  const { sent, mailer } = fakeMailer();
  const first = await sendEnterpriseAccessInvite({ email: client.email, baseUrl, actor, mailer });
  const resent = await sendEnterpriseAccessInvite({ email: client.email, baseUrl, actor, mailer });
  assert.equal(resent.item.id, first.item.id, "повторная выдача обновляет ту же запись");
  assert.notEqual(resent.link, first.link);
  assert.equal(sent.length, 2);
  const oldToken = new URL(first.link).searchParams.get("token") ?? "";
  const newToken = new URL(resent.link).searchParams.get("token") ?? "";
  await assert.rejects(
    () => acceptEnterpriseAccess({ token: oldToken, user: { id: client.id, email: client.email } }),
    (error: unknown) => error instanceof EnterpriseAccessError && error.code === "INVALID_TOKEN",
  );
  await acceptEnterpriseAccess({ token: newToken, user: { id: client.id, email: client.email } });
  assert.equal((await enterpriseAccessStatus(client.id, client.email)).active, true);

  const revoked = await revokeEnterpriseAccess({ id: first.item.id, actor });
  assert.equal(revoked.item.status, "revoked");
  assert.equal(revoked.item.active, false);
  assert.equal((await enterpriseAccessStatus(client.id, client.email)).active, false);
  const items = await listEnterpriseAccess();
  assert.ok(items.some(item => item.id === first.item.id && item.status === "revoked"));
});

test("истёкшая ссылка и ошибка почты дают понятные ответы", async () => {
  const client = await createUser("expired@example.test", "password-123");
  const { mailer } = fakeMailer();
  const now = new Date("2026-12-23T10:00:00.000Z");
  const created = await sendEnterpriseAccessInvite({ email: client.email, baseUrl, actor, mailer, now });
  const token = new URL(created.link).searchParams.get("token") ?? "";
  await assert.rejects(
    () => acceptEnterpriseAccess({ token, user: { id: client.id, email: client.email }, now: new Date(now.getTime() + 15 * 24 * 60 * 60 * 1000) }),
    (error: unknown) => error instanceof EnterpriseAccessError && error.statusCode === 410 && error.code === "EXPIRED",
  );

  const failing = async () => {
    throw new Error("SMTP недоступен");
  };
  await assert.rejects(
    () => sendEnterpriseAccessInvite({ email: "nomail@example.test", baseUrl, actor, mailer: failing }),
    (error: unknown) => error instanceof EnterpriseAccessError && error.statusCode === 502 && error.code === "MAIL_FAILED",
  );
  await assert.rejects(
    () => sendEnterpriseAccessInvite({ email: "not-an-email", baseUrl, actor, mailer }),
    (error: unknown) => error instanceof EnterpriseAccessError && error.statusCode === 400 && error.code === "INVALID_EMAIL",
  );
});

test("доступ открывает компании и счета, но тариф остаётся прежним", async (t) => {
  const Fastify = (await import("fastify")).default;
  const cookie = (await import("@fastify/cookie")).default;
  const { registerEnterpriseAccessRoutes } = await import("./enterprise-access-routes.js");
  const { registerOrganizationRoutes } = await import("./routes.js");
  const app = Fastify();
  t.after(async () => {
    await app.close();
  });
  await app.register(cookie);
  await registerEnterpriseAccessRoutes(app);
  await registerOrganizationRoutes(app);
  await app.ready();

  const client = await createUser("gate@example.test", "password-123");
  const session = await createSession(client.id);
  const headers = { cookie: `webnestdev_session=${session.id}` };
  const { mailer } = fakeMailer();
  const invited = await sendEnterpriseAccessInvite({ email: client.email, baseUrl, actor, mailer });
  const token = new URL(invited.link).searchParams.get("token") ?? "";

  const meBefore = await app.inject({ method: "GET", url: "/api/enterprise-access/me", headers });
  assert.equal(meBefore.statusCode, 200);
  assert.equal(meBefore.json().access.active, false);
  const deniedBefore = await app.inject({ method: "GET", url: "/api/organizations", headers });
  assert.equal(deniedBefore.statusCode, 403, "без доступа компании закрыты на «Старте»");

  const accept = await app.inject({ method: "POST", url: "/api/enterprise-access/accept", headers, payload: { token } });
  assert.equal(accept.statusCode, 200);
  assert.equal(accept.json().ok, true);
  assert.equal(accept.json().access.active, true);
  const meAfter = await app.inject({ method: "GET", url: "/api/enterprise-access/me", headers });
  assert.equal(meAfter.json().access.active, true);
  const allowedAfter = await app.inject({ method: "GET", url: "/api/organizations", headers });
  assert.equal(allowedAfter.statusCode, 200, "активный доступ открывает компании");
  assert.equal(await accountPlanFor(client.id), "free", "личный тариф не изменился");

  await revokeEnterpriseAccess({ id: invited.item.id, actor });
  const deniedAfterRevoke = await app.inject({ method: "GET", url: "/api/organizations", headers });
  assert.equal(deniedAfterRevoke.statusCode, 403, "после отзыва компании снова закрыты");
});

test("удалённая админка: нужен Bearer-токен администратора", async (t) => {
  const Fastify = (await import("fastify")).default;
  const { registerAdminEnterpriseAccessRoutes } = await import("../routes/admin-enterprise-access.js");
  const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");
  const app = Fastify();
  t.after(async () => {
    await app.close();
  });
  await registerAdminEnterpriseAccessRoutes(app);
  await app.ready();

  const anonymous = await app.inject({ method: "GET", url: "/api/admin/enterprise-access" });
  assert.equal(anonymous.statusCode, 401);

  const admin = await createAdmin("access-admin@example.test", "correct-horse-battery");
  const session = await createAdminSession(admin.id);
  const auth = { authorization: "Bearer " + session.token };
  const list = await app.inject({ method: "GET", url: "/api/admin/enterprise-access", headers: auth });
  assert.equal(list.statusCode, 200);
  assert.ok(Array.isArray(list.json().items));

  const bad = await app.inject({ method: "POST", url: "/api/admin/enterprise-access", headers: auth, payload: { email: "bad" } });
  assert.equal(bad.statusCode, 400);
  const missingResend = await app.inject({ method: "POST", url: "/api/admin/enterprise-access/ent_missing/resend", headers: auth });
  assert.equal(missingResend.statusCode, 404);
  const missingRevoke = await app.inject({ method: "DELETE", url: "/api/admin/enterprise-access/ent_missing", headers: auth });
  assert.equal(missingRevoke.statusCode, 404);
});
