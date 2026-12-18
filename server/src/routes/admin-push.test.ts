import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "admin-push-routes-"));

const Fastify = (await import("fastify")).default;
const { registerAdminPushRoutes } = await import("./admin-push.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");
const { listPushSubscriptions } = await import("../push/push-store.js");

const app = Fastify();
await registerAdminPushRoutes(app);

const admin = await createAdmin("push-admin@example.test", "admin-password-123");
const session = await createAdminSession(admin.id);
const auth = { authorization: "Bearer " + session.token };

test("подписка требует админ-сессию и проверяет Expo-токен", async () => {
  const anonymous = await app.inject({
    method: "POST",
    url: "/api/admin/push/subscribe",
    payload: { token: "ExponentPushToken[abcdefghijklmnopqrstuv]", platform: "android", deviceId: "d1", topics: ["signups"] },
  });
  assert.equal(anonymous.statusCode, 401);

  const invalid = await app.inject({
    method: "POST",
    url: "/api/admin/push/subscribe",
    headers: auth,
    payload: { token: "not-expo", platform: "android", deviceId: "d1", topics: ["signups"] },
  });
  assert.equal(invalid.statusCode, 400);
});

test("subscribe сохраняет подписку, отбрасывает неизвестные темы и обновляет устройство по deviceId", async () => {
  const token = "ExponentPushToken[first-device-token]";
  const payload = {
    token,
    platform: "android",
    deviceId: "adm-device-1",
    deviceName: "Pixel 8",
    appVersion: "1.0.0",
    topics: ["signups", "payments", "unknown-topic"],
  };
  const subscribed = await app.inject({
    method: "POST",
    url: "/api/admin/push/subscribe",
    headers: auth,
    payload,
  });
  assert.equal(subscribed.statusCode, 200);
  assert.deepEqual(subscribed.json(), {
    ok: true,
    subscribed: true,
    subscription: { topics: ["signups", "payments"] },
  });
  assert.equal(subscribed.headers["cache-control"], "no-store, no-cache, must-revalidate, max-age=0");

  const rows = await listPushSubscriptions();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].token, token);
  assert.equal(rows[0].adminId, admin.id);
  assert.equal(rows[0].deviceName, "Pixel 8");

  const nextToken = "ExponentPushToken[second-device-token]";
  const updated = await app.inject({
    method: "POST",
    url: "/api/admin/push/subscribe",
    headers: auth,
    payload: { token: nextToken, platform: "ios", deviceId: "adm-device-1", topics: [] },
  });
  assert.equal(updated.statusCode, 200);
  assert.deepEqual(updated.json(), { ok: true, subscribed: true, subscription: { topics: [] } });

  const afterUpdate = await listPushSubscriptions();
  assert.equal(afterUpdate.length, 1);
  assert.equal(afterUpdate[0].token, nextToken);
  assert.deepEqual(afterUpdate[0].topics, []);
});

test("unsubscribe требует сессию и удаляет подписку", async () => {
  const token = "ExponentPushToken[unsubscribe-me]";
  const subscribed = await app.inject({
    method: "POST",
    url: "/api/admin/push/subscribe",
    headers: auth,
    payload: { token, platform: "android", deviceId: "adm-device-2", topics: ["support"] },
  });
  assert.equal(subscribed.statusCode, 200);

  const anonymous = await app.inject({
    method: "POST",
    url: "/api/admin/push/unsubscribe",
    payload: { token },
  });
  assert.equal(anonymous.statusCode, 401);

  const removed = await app.inject({
    method: "POST",
    url: "/api/admin/push/unsubscribe",
    headers: auth,
    payload: { token },
  });
  assert.equal(removed.statusCode, 200);
  assert.deepEqual(removed.json(), { ok: true });
  assert.equal((await listPushSubscriptions()).some(row => row.token === token), false);
});
