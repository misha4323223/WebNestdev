import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "moderation-push-"));

const { createAdmin } = await import("../admin/admin-store.js");
const { deletePushSubscription, listPushSubscriptions, normalizePushTopics, upsertPushSubscription } = await import("./push-store.js");
const { isAllowedAdminRoute, resetPushState } = await import("./push-service.js");
const { setPushTransport } = await import("./push-sender.js");
const {
  notifyAbuseComplaintCreated,
  notifyHostingAbuseCheck,
  notifyOnboardingCompleted,
  notifyShowcaseRemoved,
  notifyShowcaseSubmitted,
  notifySitePublished,
} = await import("./moderation-events.js");

type Sent = {
  to: string;
  title: string;
  body: string;
  channelId: string;
  data: { route: string; topic: string; event: string };
};

async function clearSubscriptions() {
  for (const row of await listPushSubscriptions()) await deletePushSubscription(row.token);
}

test("новые темы и маршруты принимаются контрактом", () => {
  assert.deepEqual(normalizePushTopics(["hosting", "showcase", "abuse", "unknown"]), ["hosting", "showcase", "abuse"]);
  assert.equal(isAllowedAdminRoute("/hosting"), true);
  assert.equal(isAllowedAdminRoute("/showcase/site-1"), true);
  assert.equal(isAllowedAdminRoute("/abuse/5f0c6f1e-2a64-4c8e-9a3e-1b2c3d4e5f60"), true);
  assert.equal(isAllowedAdminRoute("/onboarding"), true);
  assert.equal(isAllowedAdminRoute("//evil.example/abuse"), false);
  assert.equal(isAllowedAdminRoute("https://evil.example/hosting"), false);
});

test("публикация, витрина, жалобы и автопроверка уходят в push с нужной темой, текстом и маршрутом", async () => {
  resetPushState();
  await clearSubscriptions();
  const admin = await createAdmin("moderation-owner@example.test", "admin-password-123");
  await upsertPushSubscription({
    token: "ExponentPushToken[moderation-admin]",
    adminId: admin.id,
    platform: "android",
    deviceId: "moderation-device",
    topics: ["hosting", "showcase", "abuse", "signups"],
  });

  const sent: Sent[] = [];
  setPushTransport(async (_url, init) => {
    const batch = JSON.parse(init.body) as Sent[];
    sent.push(...batch);
    return { ok: true, status: 200, json: async () => ({ data: batch.map((_, index) => ({ status: "ok", id: String(index) })) }) };
  });

  try {
    await notifySitePublished({
      siteId: "site-1",
      slug: "my-shop",
      releaseId: "release-1",
      ownerUserId: "owner-1",
      ownerEmail: "owner@example.test",
      firstPublish: true,
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].data.topic, "hosting");
    assert.equal(sent[0].data.event, "hosting.published");
    assert.equal(sent[0].data.route, "/hosting");
    assert.equal(sent[0].title, "Новый сайт опубликован");
    assert.match(sent[0].body, /my-shop · owner@example\.test/);

    await notifySitePublished({
      siteId: "site-1",
      slug: "my-shop",
      releaseId: "release-2",
      ownerUserId: "owner-1",
      ownerEmail: "owner@example.test",
      firstPublish: false,
    });
    // То же событие для того же сайта в пределах 10 минут не повторяется.
    assert.equal(sent.length, 1);

    await notifyShowcaseSubmitted({
      siteId: "site-1",
      title: "Мой магазин",
      ownerUserId: "owner-1",
      ownerEmail: "owner@example.test",
      status: "pending",
      created: true,
    });
    assert.equal(sent.length, 2);
    assert.equal(sent[1].data.topic, "showcase");
    assert.equal(sent[1].data.event, "showcase.entry.created");
    assert.equal(sent[1].data.route, "/showcase/site-1");
    assert.equal(sent[1].title, "Новая карточка витрины");
    assert.match(sent[1].body, /Мой магазин · owner@example\.test · ждёт проверки/);

    await notifyShowcaseSubmitted({
      siteId: "site-1",
      title: "Мой магазин",
      ownerUserId: "owner-1",
      ownerEmail: "owner@example.test",
      status: "pending",
      created: false,
    });
    assert.equal(sent.length, 2);

    await notifyShowcaseRemoved({
      siteId: "site-1",
      title: "Мой магазин",
      ownerUserId: "owner-1",
      ownerEmail: "owner@example.test",
    });
    assert.equal(sent.length, 2);

    await notifyAbuseComplaintCreated({
      id: "5f0c6f1e-2a64-4c8e-9a3e-1b2c3d4e5f60",
      category: "fraud-phishing",
      targetHost: "my-shop.host.nestdev.ru",
      description: "Поддельная форма оплаты собирает данные карты.",
    });
    assert.equal(sent.length, 3);
    assert.equal(sent[2].data.topic, "abuse");
    assert.equal(sent[2].data.event, "abuse.complaint.created");
    assert.deepEqual(sent[2].data.route, "/abuse/5f0c6f1e-2a64-4c8e-9a3e-1b2c3d4e5f60");
    assert.equal(sent[2].title, "Новая жалоба");
    assert.match(sent[2].body, /Мошенничество и фишинг · my-shop\.host\.nestdev\.ru/);

    await notifyHostingAbuseCheck({
      siteId: "site-1",
      slug: "my-shop",
      host: "my-shop.host.nestdev.ru",
      userId: "owner-1",
      status: "blocked",
      action: "suspended",
      actionNote: "Найдена форма с паролем",
      findings: [{ source: "heuristics", severity: "critical", category: "phishing", title: "Форма с паролем", evidence: "<form>" }],
    });
    assert.equal(sent.length, 4);
    assert.equal(sent[3].data.topic, "abuse");
    assert.equal(sent[3].data.event, "hosting.abuse_check.suspended");
    assert.equal(sent[3].data.route, "/hosting");
    assert.equal(sent[3].title, "Сайт снят автопроверкой");
    assert.match(sent[3].body, /Найдена форма с паролем/);

    await notifyHostingAbuseCheck({
      siteId: "site-2",
      slug: "clean-site",
      host: "clean-site.host.nestdev.ru",
      userId: "owner-2",
      status: "clean",
      action: "none",
      actionNote: "",
      findings: [],
    });
    assert.equal(sent.length, 4);

    await notifyOnboardingCompleted({
      userId: "new-user-1",
      email: "new@example.test",
      role: "Студент",
      idea: "Приложение для учёбы",
      source: "Telegram",
    });
    assert.equal(sent.length, 5);
    assert.equal(sent[4].data.topic, "signups");
    assert.equal(sent[4].data.event, "user.onboarding");
    assert.equal(sent[4].data.route, "/onboarding");
    assert.equal(sent[4].title, "Знакомство заполнено");
    assert.match(sent[4].body, /new@example\.test · Студент · Telegram · Приложение для учёбы/);
    assert.equal(sent[4].channelId, "admin-alerts");
  } finally {
    setPushTransport(null);
  }
});
