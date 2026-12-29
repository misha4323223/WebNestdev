import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "visitor-push-"));

const { createAdmin } = await import("../admin/admin-store.js");
const { deletePushSubscription, listPushSubscriptions, normalizePushTopics, upsertPushSubscription } = await import("./push-store.js");
const { isAllowedAdminRoute, resetPushState } = await import("./push-service.js");
const { setPushTransport } = await import("./push-sender.js");
const { notifyLandingVisitor } = await import("./visitor-events.js");

type Sent = {
  to: string;
  title: string;
  body: string;
  data: { route: string; topic: string; event: string };
};

test("тема visitors принимается контрактом, маршрут /visitors разрешён", () => {
  assert.deepEqual(normalizePushTopics(["visitors", "unknown"]), ["visitors"]);
  assert.equal(isAllowedAdminRoute("/visitors"), true);
  assert.equal(isAllowedAdminRoute("https://evil.example/visitors"), false);
});

test("новый посетитель главной уходит в push темы visitors", async () => {
  resetPushState();
  for (const row of await listPushSubscriptions()) await deletePushSubscription(row.token);
  const admin = await createAdmin("visitor-owner@example.test", "admin-password-123");
  await upsertPushSubscription({
    token: "ExponentPushToken[visitor-admin]",
    adminId: admin.id,
    platform: "android",
    deviceId: "visitor-device",
    topics: ["visitors"],
  });

  const sent: Sent[] = [];
  setPushTransport(async (_url, init) => {
    const batch = JSON.parse(init.body) as Sent[];
    sent.push(...batch);
    return { ok: true, status: 200, json: async () => ({ data: batch.map((_, index) => ({ status: "ok", id: String(index) })) }) };
  });

  try {
    await notifyLandingVisitor({
      visitorId: "visitor-push-0001",
      referrer: "https://ya.ru/search?text=nestdev",
      locale: "ru",
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.data.topic, "visitors");
    assert.equal(sent[0]!.data.event, "landing.visit");
    assert.equal(sent[0]!.data.route, "/visitors");
    assert.equal(sent[0]!.title, "Новый посетитель на главной");
    assert.match(sent[0]!.body, /источник: ya\.ru · ru/);

    sent.length = 0;
    await notifyLandingVisitor({ visitorId: "visitor-push-0002", referrer: "", locale: "ru" });
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.body, /прямой заход · ru/);
  } finally {
    setPushTransport(null);
    resetPushState();
  }
});
