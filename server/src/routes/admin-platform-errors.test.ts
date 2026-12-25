import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Админский API внутреннего канала ошибок платформы: Bearer-токен, список с фильтрами,
 * детали со случаями, смена статуса и запись в журнал безопасности. Хранилище — временный
 * JSON-каталог, база не нужна.
 */
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "admin-platform-errors-"));

const Fastify = (await import("fastify")).default;
const { registerAdminRoutes } = await import("./admin.js");
const { registerAdminPlatformErrorRoutes } = await import("./admin-platform-errors.js");
const { NO_STORE_HEADERS } = await import("./cache-headers.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");
const { reportPlatformError } = await import("../platform-errors/service.js");
const { listAudit } = await import("../security/audit-journal.js");

const app = Fastify();
await registerAdminRoutes(app);
await registerAdminPlatformErrorRoutes(app);

const admin = await createAdmin("platform-errors-admin@example.test", "correct-horse-battery");
const session = await createAdminSession(admin.id);
const AUTH = { authorization: "Bearer " + session.token };

let groupId = "";
let autoId = "";

function list(query = "", headers: Record<string, string> = AUTH) {
  return app.inject({ method: "GET", url: "/api/admin/platform-errors" + query, headers });
}

test("маршруты ошибок платформы закрыты без админ-токена", async () => {
  for (const request of [
    { method: "GET" as const, url: "/api/admin/platform-errors" },
    { method: "GET" as const, url: "/api/admin/platform-errors/00000000-0000-4000-8000-000000000000" },
    { method: "PATCH" as const, url: "/api/admin/platform-errors/00000000-0000-4000-8000-000000000000", payload: { status: "resolved" } },
  ]) {
    const response = await app.inject(request);
    assert.equal(response.statusCode, 401, request.method + " " + request.url);
  }
});

test("админ видит список, сводку, фильтры и детали без секретов", async () => {
  const first = await reportPlatformError({
    source: "agent",
    area: "hosting",
    tool: "hosting.publish",
    summary: "hosting.publish: публикация падает с кодом 500",
    expected: "Сайт публикуется по нажатию",
    actual: "HTTP 500 token=supersecret-admin-value",
    workaround: "пробую повторную публикацию",
    severity: "blocker",
    userId: "user-admin-1",
    projectId: "proj-admin-1",
    conversationId: "conv-admin-1",
    runId: "run-admin-1",
    now: new Date(Date.now() - 60_000),
  });
  assert.ok(first.id);
  groupId = first.id;
  await reportPlatformError({
    source: "agent",
    area: "hosting",
    tool: "hosting.publish",
    summary: "hosting.publish: публикация падает с кодом 502",
    expected: "Сайт публикуется по нажатию",
    actual: "HTTP 502 без подробностей",
    userId: "user-admin-2",
    projectId: "proj-admin-2",
    now: new Date(Date.now() - 30_000),
  });
  const auto = await reportPlatformError({
    source: "auto",
    area: "browser",
    tool: "browser.runtime",
    summary: "browser.runtime: Chromium завершился с кодом 137",
    actual: "internal_error: chromium unavailable",
    userId: "user-admin-3",
    projectId: "proj-admin-3",
    now: new Date(Date.now() - 10_000),
  });
  assert.ok(auto.id);
  autoId = auto.id;

  const response = await list();
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], NO_STORE_HEADERS["cache-control"]);
  const body = response.json() as {
    items: Array<{
      id: string; occurrences: number; affectedUsers: number; source: string; actual: string;
      area: string; severity: string; status: string; expected: string; workaround: string; lastRunId: string;
    }>;
    total: number;
    limit: number;
    offset: number;
    summary: { total: number; open: number; active: number; autoCaptured: number; affectedUsers: number };
    catalog: { areas: Array<{ value: string; label: string }>; statuses: Array<{ value: string; label: string }> };
  };
  assert.equal(body.total, 2);
  assert.equal(body.items.length, 2);
  assert.equal(body.items[0]?.id, autoId, "новые сверху");
  assert.equal(body.items[1]?.id, groupId);
  assert.equal(body.items[1]?.occurrences, 2);
  assert.equal(body.items[1]?.affectedUsers, 2);
  assert.equal(body.summary.total, 2);
  assert.equal(body.summary.open, 2);
  assert.equal(body.summary.active, 2);
  assert.equal(body.summary.autoCaptured, 1);
  assert.equal(body.summary.affectedUsers, 3);
  assert.ok(body.catalog.areas.some(item => item.value === "preview" && item.label === "Предпросмотр"));
  assert.ok(body.catalog.statuses.some(item => item.value === "resolved" && item.label === "Исправлена"));
  assert.doesNotMatch(response.payload, /supersecret-admin-value/);

  const hosting = await list("?area=hosting");
  assert.equal(hosting.statusCode, 200);
  const hostingBody = hosting.json() as { items: Array<{ id: string }>; total: number };
  assert.equal(hostingBody.total, 1);
  assert.equal(hostingBody.items[0]?.id, groupId);

  const autoOnly = await list("?source=auto");
  assert.deepEqual((autoOnly.json() as { items: Array<{ id: string }> }).items.map(item => item.id), [autoId]);

  const byOccurrences = await list("?sort=occurrences");
  assert.equal((byOccurrences.json() as { items: Array<{ id: string }> }).items[0]?.id, groupId);
  const search = await list("?query=chromium");
  assert.deepEqual((search.json() as { items: Array<{ id: string }> }).items.map(item => item.id), [autoId]);
  const paged = await list("?limit=1&offset=1");
  assert.equal((paged.json() as { total: number }).total, 2);
  assert.equal((paged.json() as { items: unknown[] }).items.length, 1);

  for (const bad of ["?area=nope", "?status=weird", "?source=human", "?limit=1000", "?sort=bad"]) {
    const invalid = await list(bad);
    assert.equal(invalid.statusCode, 400, bad);
    assert.ok((invalid.json() as { error: string }).error);
  }

  const detail = await app.inject({ method: "GET", url: "/api/admin/platform-errors/" + groupId, headers: AUTH });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.headers["cache-control"], NO_STORE_HEADERS["cache-control"]);
  const detailBody = detail.json() as {
    item: { id: string; occurrences: number; status: string; actual: string; expected: string; workaround: string };
    occurrences: Array<{ userId: string; message: string; errorId: string }>;
    occurrencesTotal: number;
  };
  assert.equal(detailBody.item.id, groupId);
  assert.equal(detailBody.item.status, "open");
  assert.equal(detailBody.item.occurrences, 2);
  assert.equal(detailBody.occurrencesTotal, 2);
  assert.equal(detailBody.occurrences.length, 2);
  assert.equal(detailBody.occurrences[0]?.userId, "user-admin-2", "последний случай первый");
  assert.ok(detailBody.occurrences.every(item => item.errorId === groupId));
  assert.doesNotMatch(detail.payload, /supersecret-admin-value/);
  assert.match(detailBody.occurrences[1]?.message ?? "", /\[скрыто\]/, "первый случай хранит очищенный текст");

  const missing = await app.inject({ method: "GET", url: "/api/admin/platform-errors/00000000-0000-4000-8000-000000000000", headers: AUTH });
  assert.equal(missing.statusCode, 404);
  const badId = await app.inject({ method: "GET", url: "/api/admin/platform-errors/bad!id", headers: AUTH });
  assert.equal(badId.statusCode, 400);
});

test("PATCH меняет статус и заметку, пишет аудит и не принимает мусор", async () => {
  const progress = await app.inject({
    method: "PATCH",
    url: "/api/admin/platform-errors/" + groupId,
    headers: AUTH,
    payload: { status: "in_progress", note: "смотрю логи публикации" },
  });
  assert.equal(progress.statusCode, 200);
  assert.equal(progress.headers["cache-control"], NO_STORE_HEADERS["cache-control"]);
  const progressBody = progress.json() as { ok: boolean; item: { status: string; adminNote: string; resolvedAt: string } };
  assert.equal(progressBody.ok, true);
  assert.equal(progressBody.item.status, "in_progress");
  assert.equal(progressBody.item.adminNote, "смотрю логи публикации");
  assert.equal(progressBody.item.resolvedAt, "");

  const active = await list("?status=active");
  assert.equal((active.json() as { total: number }).total, 2, "in_progress входит в активные");
  const progressOnly = await list("?status=in_progress");
  assert.deepEqual((progressOnly.json() as { items: Array<{ id: string }> }).items.map(item => item.id), [groupId]);

  const resolved = await app.inject({
    method: "PATCH",
    url: "/api/admin/platform-errors/" + groupId,
    headers: AUTH,
    payload: { status: "resolved" },
  });
  assert.equal(resolved.statusCode, 200);
  const resolvedBody = resolved.json() as { ok: boolean; item: { status: string; adminNote: string; resolvedAt: string } };
  assert.equal(resolvedBody.item.status, "resolved");
  assert.equal(resolvedBody.item.adminNote, "смотрю логи публикации", "заметка сохраняется без нового поля");
  assert.ok(resolvedBody.item.resolvedAt.length > 10, "resolvedAt заполняется при закрытии");

  const activeAfter = await list("?status=active");
  assert.deepEqual((activeAfter.json() as { items: Array<{ id: string }> }).items.map(item => item.id), [autoId]);
  const resolvedList = await list("?status=resolved");
  assert.deepEqual((resolvedList.json() as { items: Array<{ id: string }> }).items.map(item => item.id), [groupId]);

  const audit = await listAudit({ action: "platform.error.updated", limit: 10 });
  assert.ok(audit.some(entry => entry.target === groupId && entry.details.status === "in_progress" && entry.details.previousStatus === "open"));
  assert.ok(audit.some(entry => entry.target === groupId && entry.details.status === "resolved" && entry.actorId === admin.id));

  for (const payload of [{ status: "done" }, { status: "open", extra: true }, {}, { status: "open", note: "x".repeat(1001) }]) {
    const invalid = await app.inject({
      method: "PATCH",
      url: "/api/admin/platform-errors/" + groupId,
      headers: AUTH,
      payload,
    });
    assert.equal(invalid.statusCode, 400, JSON.stringify(payload).slice(0, 60));
  }
  const missing = await app.inject({
    method: "PATCH",
    url: "/api/admin/platform-errors/00000000-0000-4000-8000-000000000000",
    headers: AUTH,
    payload: { status: "resolved" },
  });
  assert.equal(missing.statusCode, 404);
  const badId = await app.inject({
    method: "PATCH",
    url: "/api/admin/platform-errors/bad!id",
    headers: AUTH,
    payload: { status: "resolved" },
  });
  assert.equal(badId.statusCode, 400);
});
