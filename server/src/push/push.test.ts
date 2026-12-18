import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "admin-push-"));

const { createAdmin } = await import("../admin/admin-store.js");
const {
  deletePushSubscription,
  getPushSubscription,
  isExpoPushToken,
  listPushSubscriptions,
  markPushFailure,
  normalizePushTopics,
  upsertPushSubscription,
} = await import("./push-store.js");
const {
  flushPushDigest,
  isAllowedAdminRoute,
  isMskNight,
  notifyAdminPush,
  resetPushState,
} = await import("./push-service.js");
const { sendExpoPushBatch, setPushTransport } = await import("./push-sender.js");

const TOKEN_A = "ExponentPushToken[test-device-a]";
const TOKEN_B = "ExponentPushToken[test-device-b]";

async function makeAdmin(email: string) {
  return createAdmin(email, "admin-password-123");
}

async function clearSubscriptions() {
  for (const row of await listPushSubscriptions()) await deletePushSubscription(row.token);
}

function okTickets(count: number) {
  return Array.from({ length: count }, (_, index) => ({ status: "ok" as const, id: "ticket-" + index }));
}

test("темы и токены нормализуются по контракту", () => {
  assert.equal(isExpoPushToken(TOKEN_A), true);
  assert.equal(isExpoPushToken("not-a-token"), false);
  assert.deepEqual(normalizePushTopics(["support", "unknown", "signups", "support"]), ["support", "signups"]);
  assert.deepEqual(normalizePushTopics("signups"), []);
  assert.equal(isAllowedAdminRoute("/clients"), true);
  assert.equal(isAllowedAdminRoute("/support/ticket-123"), true);
  assert.equal(isAllowedAdminRoute("/user/user-1"), true);
  assert.equal(isAllowedAdminRoute("/quotas"), true);
  assert.equal(isAllowedAdminRoute("https://evil.example/clients"), false);
  assert.equal(isAllowedAdminRoute("//evil.example"), false);
});

test("подписка обновляется по deviceId, токен уникален, 5 ошибок отключают запись", async () => {
  await clearSubscriptions();
  const admin = await makeAdmin("store-owner@example.test");
  const first = await upsertPushSubscription({
    token: TOKEN_A,
    adminId: admin.id,
    platform: "android",
    deviceId: "device-1",
    deviceName: "Pixel 8",
    appVersion: "1.0.0",
    topics: ["signups", "bogus", "nodes"],
  });
  assert.deepEqual(first.topics, ["signups", "nodes"]);
  assert.equal(first.failures, 0);

  const updated = await upsertPushSubscription({
    token: TOKEN_B,
    adminId: admin.id,
    platform: "android",
    deviceId: "device-1",
    topics: ["payments"],
  });
  assert.equal(updated.token, TOKEN_B);
  assert.equal(updated.createdAt, first.createdAt);
  assert.equal(await getPushSubscription(TOKEN_A), null);
  assert.equal((await listPushSubscriptions()).length, 1);

  for (let attempt = 1; attempt <= 5; attempt++) {
    const saved = await markPushFailure(TOKEN_B, "Expo error " + attempt);
    assert.equal(saved?.failures, attempt);
    assert.equal(saved?.disabled, attempt >= 5);
  }
  assert.match((await getPushSubscription(TOKEN_B))?.lastError ?? "", /Expo error 5/);
  assert.equal(await deletePushSubscription(TOKEN_B), true);
  assert.equal(await deletePushSubscription(TOKEN_B), false);
});

test("отправка в Expo: пачка до 100, формат сообщения, заголовки и DeviceNotRegistered", async () => {
  await clearSubscriptions();
  const admin = await makeAdmin("send-owner@example.test");
  await upsertPushSubscription({
    token: TOKEN_A,
    adminId: admin.id,
    platform: "android",
    deviceId: "send-device-1",
    topics: ["signups"],
  });
  await upsertPushSubscription({
    token: TOKEN_B,
    adminId: admin.id,
    platform: "android",
    deviceId: "send-device-2",
    topics: ["signups"],
  });

  const calls: Array<{ url: string; init: { method: string; headers: Record<string, string>; body: string } }> = [];
  setPushTransport(async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ data: [{ status: "ok", id: "1" }, { status: "ok", id: "2" }] }) };
  });
  const now = new Date("2026-06-01T09:00:00.000Z"); // 12:00 МСК
  const result = await notifyAdminPush(
    {
      topic: "signups",
      event: "user.registered",
      title: "Новый клиент",
      body: "new@example.test зарегистрировался",
      route: "https://evil.example/clients",
      key: "user.registered:new",
    },
    { now: () => now },
  );
  assert.deepEqual(result, { sent: 2, failed: 0 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://exp.host/--/api/v2/push/send");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Accept, "application/json");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  const payload = JSON.parse(calls[0].init.body) as Array<Record<string, unknown>>;
  assert.equal(payload.length, 2);
  assert.equal(payload[0].channelId, "admin-alerts");
  assert.equal(payload[0].sound, "default");
  assert.equal(payload[0].priority, "high");
  assert.deepEqual(payload[0].data, { route: "/clients", topic: "signups", event: "user.registered" });

  // DeviceNotRegistered удаляет токен сразу, обычная ошибка копится.
  resetPushState();
  await upsertPushSubscription({
    token: "ExponentPushToken[dead-device]",
    adminId: admin.id,
    platform: "android",
    deviceId: "dead-device",
    topics: ["signups"],
  });
  const failed = await notifyAdminPush(
    {
      topic: "signups",
      event: "user.registered",
      title: "Новый клиент",
      body: "second@example.test зарегистрировался",
      route: "/clients",
      key: "user.registered:second",
    },
    {
      now: () => new Date("2026-06-01T09:20:00.000Z"),
      sendBatch: async messages => messages.map(message =>
        message.to === "ExponentPushToken[dead-device]"
          ? { status: "error", details: { error: "DeviceNotRegistered" } }
          : { status: "ok", id: "ok" },
      ),
    },
  );
  assert.equal(failed.failed, 1);
  assert.equal(await getPushSubscription("ExponentPushToken[dead-device]"), null);

  // Транспорт отправителя проверяется отдельно: пачка и ответ без тикетов.
  setPushTransport(async () => ({ ok: false, status: 500, text: async () => "boom" }));
  await assert.rejects(
    sendExpoPushBatch([{ to: TOKEN_A, title: "t", body: "b", data: { route: "/clients", topic: "signups", event: "e" }, sound: "default", priority: "high", channelId: "admin-alerts" }]),
    /Expo Push HTTP 500/,
  );
  setPushTransport(null);
});

test("дебаунс — одно событие не чаще раза в 10 минут на админа, тема и статус админа учитываются", async () => {
  resetPushState();
  await clearSubscriptions();
  const admin = await makeAdmin("debounce-owner@example.test");
  await upsertPushSubscription({
    token: "ExponentPushToken[debounce-a]",
    adminId: admin.id,
    platform: "android",
    deviceId: "debounce-device-a",
    topics: ["signups", "nodes"],
  });
  await upsertPushSubscription({
    token: "ExponentPushToken[debounce-b]",
    adminId: admin.id,
    platform: "android",
    deviceId: "debounce-device-b",
    topics: ["payments"],
  });
  await upsertPushSubscription({
    token: "ExponentPushToken[inactive-admin]",
    adminId: "no-such-admin",
    platform: "android",
    deviceId: "inactive-device",
    topics: ["signups"],
  });

  const messages: Array<{ to: string }> = [];
  const sendBatch = async (batch: Array<{ to: string }>) => {
    messages.push(...batch);
    return okTickets(batch.length);
  };
  const base = Date.parse("2026-06-01T09:00:00.000Z"); // 12:00 МСК
  const event = {
    topic: "signups" as const,
    event: "user.registered",
    title: "Новый клиент",
    body: "one@example.test зарегистрировался",
    route: "/clients",
    key: "user.registered:one",
  };
  const first = await notifyAdminPush(event, { now: () => new Date(base), sendBatch });
  assert.equal(first.sent, 1);
  assert.deepEqual(messages.map(message => message.to), ["ExponentPushToken[debounce-a]"]);

  const repeat = await notifyAdminPush(event, { now: () => new Date(base + 5 * 60_000), sendBatch });
  assert.equal(repeat.sent, 0);
  assert.equal(repeat.debounced, true);
  assert.equal(messages.length, 1);

  const later = await notifyAdminPush(event, { now: () => new Date(base + 11 * 60_000), sendBatch });
  assert.equal(later.sent, 1);
  assert.equal(messages.length, 2);

  const payments = await notifyAdminPush({ ...event, topic: "payments", route: "/money", key: "payment:1" }, { now: () => new Date(base + 12 * 60_000), sendBatch });
  assert.equal(payments.sent, 1);
  assert.equal(messages[2].to, "ExponentPushToken[debounce-b]");
  assert.equal((await listPushSubscriptions()).some(row => row.token === "ExponentPushToken[inactive-admin]"), true);
});

test("ночью incidents/nodes копятся и уходят одним дайджестом в 08:00 МСК", async () => {
  resetPushState();
  await clearSubscriptions();
  const admin = await makeAdmin("night-owner@example.test");
  await upsertPushSubscription({
    token: "ExponentPushToken[night-device]",
    adminId: admin.id,
    platform: "android",
    deviceId: "night-device",
    topics: ["incidents", "nodes"],
  });
  assert.equal(isMskNight(new Date("2026-06-01T21:00:00.000Z")), true); // 00:00 МСК
  assert.equal(isMskNight(new Date("2026-06-02T04:59:00.000Z")), true); // 07:59 МСК
  assert.equal(isMskNight(new Date("2026-06-02T05:00:00.000Z")), false); // 08:00 МСК

  const sent: Array<{ title: string; body: string; data: { route: string; topic: string; event: string } }> = [];
  const sendBatch = async (batch: Array<{ title: string; body: string; data: { route: string; topic: string; event: string } }>) => {
    sent.push(...batch.map(message => ({ title: message.title, body: message.body, data: message.data })));
    return okTickets(batch.length);
  };
  const night = new Date("2026-06-01T22:30:00.000Z"); // 01:30 МСК
  const incident = await notifyAdminPush({
    topic: "incidents",
    event: "health.danger",
    title: "Сбой платформы",
    body: "Диск 91%",
    route: "/failures",
    key: "health.danger",
  }, { now: () => night, sendBatch });
  assert.equal(incident.queued, true);
  const node = await notifyAdminPush({
    topic: "nodes",
    event: "node.pressure",
    title: "Узел переполнен",
    body: "node-1: память 4 % · диск 91 %",
    route: "/nodes",
    key: "node.pressure:node-1",
  }, { now: () => night, sendBatch });
  assert.equal(node.queued, true);
  assert.equal(sent.length, 0);

  const early = await flushPushDigest({ now: () => new Date("2026-06-02T04:00:00.000Z"), sendBatch }); // 07:00 МСК
  assert.equal(early.sent, 0);
  assert.equal(early.pending, 2);

  const morning = await flushPushDigest({ now: () => new Date("2026-06-02T05:00:00.000Z"), sendBatch }); // 08:00 МСК
  assert.equal(morning.sent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, "Сводка за ночь");
  assert.match(sent[0].body, /Сбой платформы: Диск 91%/);
  assert.match(sent[0].body, /Узел переполнен: node-1/);
  assert.equal(sent[0].data.event, "digest");
});
