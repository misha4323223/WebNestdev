import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const root = await mkdtemp(path.join(tmpdir(), "webnestdev-abuse-api-"));
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
process.env.WEBNESTDEV_STORAGE = "json";
delete process.env.DATABASE_URL;
delete process.env.SUPPORT_EMAIL_TO;

const Fastify = (await import("fastify")).default;
const { registerAbuseRoutes } = await import("./routes.js");
const { registerAbuseAdminRoutes } = await import("./admin-routes.js");
const { complaintRateLimiter } = await import("./rate-limit.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");

const app = Fastify();
await registerAbuseRoutes(app);
await registerAbuseAdminRoutes(app);

test.after(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

const validComplaint = {
  url: "https://bad.host.nestdev.ru/page",
  category: "fraud-phishing",
  description: "Страница собирает данные банковских карт под видом банка.",
  evidence: "https://example.test/screenshot",
  name: "Иван",
  contactEmail: "ivan@example.test",
  goodFaith: true,
  personalDataConsent: true,
  website: "",
};

test("публичная форма сохраняет жалобу и возвращает её номер", async () => {
  complaintRateLimiter.reset();
  const response = await app.inject({
    method: "POST",
    url: "/api/abuse/complaints",
    remoteAddress: "10.1.0.1",
    payload: validComplaint,
  });
  assert.equal(response.statusCode, 201, response.body);
  const body = response.json();
  assert.equal(body.ok, true);
  assert.match(body.complaint.id, /^[0-9a-f-]{36}$/);
  assert.equal(body.complaint.status, "new");
  assert.equal(body.complaint.targetHost, "bad.host.nestdev.ru");
  assert.equal(body.complaint.targetKind, "platform");
});

test("форма отклоняет неполные данные и ссылку без http(s)", async () => {
  complaintRateLimiter.reset();
  const noConsent = await app.inject({
    method: "POST",
    url: "/api/abuse/complaints",
    remoteAddress: "10.1.0.2",
    payload: { ...validComplaint, personalDataConsent: false },
  });
  assert.equal(noConsent.statusCode, 400);
  assert.equal(noConsent.json().code, "INVALID_COMPLAINT");

  const badUrl = await app.inject({
    method: "POST",
    url: "/api/abuse/complaints",
    remoteAddress: "10.1.0.2",
    payload: { ...validComplaint, url: "ftp://example.com/file" },
  });
  assert.equal(badUrl.statusCode, 400);
  assert.equal(badUrl.json().code, "INVALID_URL");

  const short = await app.inject({
    method: "POST",
    url: "/api/abuse/complaints",
    remoteAddress: "10.1.0.2",
    payload: { ...validComplaint, description: "мало" },
  });
  assert.equal(short.statusCode, 400);
});

test("ловушка для ботов отвечает успехом, но не сохраняет жалобу", async () => {
  complaintRateLimiter.reset();
  const response = await app.inject({
    method: "POST",
    url: "/api/abuse/complaints",
    remoteAddress: "10.1.0.3",
    payload: { ...validComplaint, website: "https://spam.example" },
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().complaint.id, "");
});

test("шестая жалоба с одного IP за десять минут получает 429", async () => {
  complaintRateLimiter.reset();
  for (let index = 0; index < 5; index += 1) {
    const response = await app.inject({
      method: "POST",
      url: "/api/abuse/complaints",
      remoteAddress: "10.1.0.4",
      payload: validComplaint,
    });
    assert.equal(response.statusCode, 201, response.body);
  }
  const blocked = await app.inject({
    method: "POST",
    url: "/api/abuse/complaints",
    remoteAddress: "10.1.0.4",
    payload: validComplaint,
  });
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.json().code, "ABUSE_RATE_LIMIT");
  assert.ok(Number(blocked.headers["retry-after"]) > 0);
});

test("админские ручки требуют админ-сессию, показывают список и меняют статус", async () => {
  complaintRateLimiter.reset();
  const created = await app.inject({
    method: "POST",
    url: "/api/abuse/complaints",
    remoteAddress: "10.1.0.5",
    payload: { ...validComplaint, url: "https://shop.example.com/catalog" },
  });
  assert.equal(created.statusCode, 201, created.body);
  const complaintId = created.json().complaint.id as string;

  const anonymous = await app.inject({ method: "GET", url: "/api/admin/abuse/complaints" });
  assert.equal(anonymous.statusCode, 401);

  const admin = await createAdmin("abuse-admin@example.test", "correct-horse-battery");
  const session = await createAdminSession(admin.id);
  const headers = { authorization: "Bearer " + session.token };

  const list = await app.inject({ method: "GET", url: "/api/admin/abuse/complaints?limit=10", headers });
  assert.equal(list.statusCode, 200, list.body);
  const payload = list.json();
  assert.ok(payload.total >= 1);
  const found = payload.complaints.find((item: { id: string }) => item.id === complaintId);
  assert.ok(found);
  assert.equal(found.targetKind, "unknown");
  assert.equal(found.status, "new");
  assert.equal(found.contactEmail, "ivan@example.test");

  const single = await app.inject({ method: "GET", url: "/api/admin/abuse/complaints/" + complaintId, headers });
  assert.equal(single.statusCode, 200);
  assert.equal(single.json().complaint.id, complaintId);

  const patched = await app.inject({
    method: "PATCH",
    url: "/api/admin/abuse/complaints/" + complaintId,
    headers,
    payload: { status: "reviewing", note: "Смотрим сайт." },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  assert.equal(patched.json().complaint.status, "reviewing");
  assert.equal(patched.json().complaint.adminNote, "Смотрим сайт.");
  assert.equal(patched.json().complaint.handledByLabel, "abuse-admin@example.test");

  const invalid = await app.inject({
    method: "PATCH",
    url: "/api/admin/abuse/complaints/" + complaintId,
    headers,
    payload: { status: "deleted" },
  });
  assert.equal(invalid.statusCode, 400);

  const missing = await app.inject({
    method: "PATCH",
    url: "/api/admin/abuse/complaints/00000000-0000-0000-0000-000000000000",
    headers,
    payload: { status: "resolved" },
  });
  assert.equal(missing.statusCode, 404);
});
