import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "landing-visits-routes-"));

const Fastify = (await import("fastify")).default;
const { registerLandingVisitsRoutes } = await import("./landing-visits.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");

const app = Fastify();
await registerLandingVisitsRoutes(app);

const admin = await createAdmin("visits-admin@example.test", "admin-password-123");
const session = await createAdminSession(admin.id);
const auth = { authorization: "Bearer " + session.token };

test("публичная отметка проверяет id и создаёт запись один раз", async () => {
  const invalid = await app.inject({
    method: "POST",
    url: "/api/landing/visit",
    payload: { visitorId: "short" },
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().code, "VISIT_INVALID");

  const payload = {
    visitorId: "visitor-route-0001-abc",
    path: "/",
    referrer: "https://ya.ru/",
    locale: "ru",
  };
  const created = await app.inject({ method: "POST", url: "/api/landing/visit", payload });
  assert.equal(created.statusCode, 201);
  assert.deepEqual(created.json(), { ok: true, created: true });
  assert.equal(created.headers["cache-control"], "no-store, no-cache, must-revalidate, max-age=0");

  const repeat = await app.inject({ method: "POST", url: "/api/landing/visit", payload });
  assert.equal(repeat.statusCode, 201);
  assert.deepEqual(repeat.json(), { ok: true, created: false });
});

test("список посетителей доступен только с админ-сессией", async () => {
  const anonymous = await app.inject({ method: "GET", url: "/api/admin/landing-visits" });
  assert.equal(anonymous.statusCode, 401);

  const badQuery = await app.inject({
    method: "GET",
    url: "/api/admin/landing-visits?days=500",
    headers: auth,
  });
  assert.equal(badQuery.statusCode, 400);

  const listed = await app.inject({
    method: "GET",
    url: "/api/admin/landing-visits?days=7&limit=10",
    headers: auth,
  });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.headers["cache-control"], "no-store, no-cache, must-revalidate, max-age=0");
  const body = listed.json();
  assert.equal(body.total, 1);
  assert.equal(body.today, 1);
  assert.equal(body.days, 7);
  assert.equal(body.byDay.length, 7);
  assert.equal(body.recent.length, 1);
  assert.equal(body.recent[0].visitorId, "visitor-route-0001-abc");
  assert.equal(body.recent[0].referrer, "https://ya.ru/");
  assert.equal(body.recent[0].locale, "ru");
});
