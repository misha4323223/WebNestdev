import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const root = await mkdtemp(path.join(tmpdir(), "webnestdev-abuse-store-"));
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
process.env.WEBNESTDEV_STORAGE = "json";
delete process.env.DATABASE_URL;

const { createAbuseComplaint, getAbuseComplaint, listAbuseComplaints, updateAbuseComplaintStatus } = await import("./store.js");
const { resolveComplaintTarget, normalizeComplaintUrl } = await import("./target.js");
const { createComplaintRateLimiter } = await import("./rate-limit.js");

test.after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("нормализация адреса принимает http(s) и добавляет схему, если её забыли", () => {
  assert.equal(normalizeComplaintUrl("https://bad.host.nestdev.ru/page?x=1#top"), "https://bad.host.nestdev.ru/page?x=1");
  assert.equal(normalizeComplaintUrl("bad.host.nestdev.ru/page"), "https://bad.host.nestdev.ru/page");
  assert.equal(normalizeComplaintUrl("ftp://example.com/file"), null);
  assert.equal(normalizeComplaintUrl("javascript:alert(1)"), null);
  assert.equal(normalizeComplaintUrl(""), null);
});

test("цель жалобы определяет поддомен платформы и неизвестный домен", async () => {
  const platform = await resolveComplaintTarget("https://coffee.host.nestdev.ru/menu", "host.nestdev.ru");
  assert.ok(platform);
  assert.equal(platform.kind, "platform");
  assert.equal(platform.hostname, "coffee.host.nestdev.ru");
  assert.equal(platform.siteSlug, "coffee");

  const unknown = await resolveComplaintTarget("https://shop.example.com/catalog", "host.nestdev.ru");
  assert.ok(unknown);
  assert.equal(unknown.kind, "unknown");
  assert.equal(unknown.hostname, "shop.example.com");
  assert.equal(unknown.siteId, "");
});

test("жалоба сохраняется, читается, фильтруется и меняет статус", async () => {
  const created = await createAbuseComplaint({
    targetUrl: "https://bad.host.nestdev.ru/page",
    targetHost: "bad.host.nestdev.ru",
    targetKind: "platform",
    siteId: "site-1",
    siteSlug: "bad",
    siteOwnerId: "owner-1",
    category: "fraud-phishing",
    description: "Страница просит данные банковской карты.",
    evidence: "https://example.test/screenshot",
    name: "Иван",
    contactEmail: "ivan@example.test",
  }, "2026-12-20T10:00:00.000Z");
  assert.equal(created.status, "new");
  assert.equal(created.handledAt, null);

  const older = await createAbuseComplaint({
    targetUrl: "https://old.host.nestdev.ru/",
    targetHost: "old.host.nestdev.ru",
    targetKind: "platform",
    siteId: "site-2",
    siteSlug: "old",
    siteOwnerId: "owner-2",
    category: "spam",
    description: "Массовая рассылка без согласия.",
    evidence: "",
    name: "",
    contactEmail: "",
  }, "2026-12-19T10:00:00.000Z");

  const listed = await listAbuseComplaints({});
  assert.equal(listed.total, 2);
  assert.equal(listed.complaints[0]!.id, created.id);
  assert.equal((await listAbuseComplaints({ status: "new" })).total, 2);
  assert.equal((await listAbuseComplaints({ siteId: "site-2" })).complaints[0]!.id, older.id);

  const updated = await updateAbuseComplaintStatus(created.id, {
    status: "reviewing",
    adminNote: "Проверяем сайт.",
    adminId: "admin-1",
    adminLabel: "admin@example.test",
    now: "2026-12-20T11:00:00.000Z",
  });
  assert.ok(updated);
  assert.equal(updated.status, "reviewing");
  assert.equal(updated.adminNote, "Проверяем сайт.");
  assert.equal(updated.handledByLabel, "admin@example.test");
  assert.equal(updated.handledAt, "2026-12-20T11:00:00.000Z");

  const preserved = await updateAbuseComplaintStatus(created.id, {
    status: "resolved",
    adminId: "admin-1",
    adminLabel: "admin@example.test",
  });
  assert.equal(preserved?.status, "resolved");
  assert.equal(preserved?.adminNote, "Проверяем сайт.");

  assert.equal((await getAbuseComplaint(created.id))?.status, "resolved");
  assert.equal(await updateAbuseComplaintStatus("missing-id", { status: "rejected", adminId: "a", adminLabel: "a" }), null);
});

test("лимит частоты жалоб пропускает пять за окно и блокирует шестую", () => {
  const limiter = createComplaintRateLimiter({ max: 5, windowMs: 10 * 60_000 });
  const now = Date.parse("2026-12-20T12:00:00.000Z");
  for (let index = 0; index < 5; index += 1) {
    assert.deepEqual(limiter.check("10.0.0.1", now + index * 1000), { allowed: true });
  }
  const blocked = limiter.check("10.0.0.1", now + 10_000);
  assert.equal(blocked.allowed, false);
  if (!blocked.allowed) assert.ok(blocked.retryAfterMs > 0);
  assert.deepEqual(limiter.check("10.0.0.2", now + 10_000), { allowed: true });
  assert.deepEqual(limiter.check("10.0.0.1", now + 10 * 60_000 + 1), { allowed: true });
});
