import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const root = await mkdtemp(path.join(tmpdir(), "webnestdev-abuse-check-admin-"));
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
process.env.WEBNESTDEV_SITES_DIR = path.join(root, "sites");
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_NODE_ID = "abuse-admin-test";
process.env.HOSTING_ENABLED = "1";
process.env.HOSTING_ABUSE_AI = "0";
delete process.env.DATABASE_URL;
delete process.env.WEB_RISK_API_KEY;
delete process.env.URLHAUS_AUTH_KEY;
delete process.env.SUPPORT_EMAIL_TO;

const Fastify = (await import("fastify")).default;
const { registerHostingAbuseCheckAdminRoutes } = await import("./admin-routes.js");
const { saveHostingAbuseCheck } = await import("./store.js");
const { createAdmin, createAdminSession } = await import("../../admin/admin-store.js");
const { createUser } = await import("../../auth/auth-store.js");
const { createProject } = await import("../../project-store.js");
const { beginPublish, createSite, finishPublish } = await import("../site-store.js");
const { ensureSiteLayout, hostingReleaseDir, switchCurrent } = await import("../paths.js");

const app = Fastify();
await registerHostingAbuseCheckAdminRoutes(app);

test.after(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

const admin = await createAdmin("checks-admin@example.test", "correct-horse-battery");
const session = await createAdminSession(admin.id);
const headers = { authorization: "Bearer " + session.token };

test("админские ручки требуют админ-сессию", async () => {
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/hosting/abuse-checks" })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/admin/hosting/abuse-checks/site-1/run" })).statusCode, 401);
});

test("список, фильтр, карточка и 404 для неизвестной проверки", async () => {
  const now = new Date().toISOString();
  await saveHostingAbuseCheck({
    siteId: "site-flagged",
    releaseId: "rel-1",
    slug: "flagged-site",
    userId: "user-1",
    host: "flagged-site.host.nestdev.ru",
    status: "suspicious",
    findings: [{ source: "heuristics", severity: "warning", category: "illegal-content", title: "Продажа или покупка наркотиков", evidence: "продам мефедрон" }],
    sources: {
      heuristics: { state: "ok" },
      webRisk: { state: "skipped" },
      urlhaus: { state: "skipped" },
      ai: { state: "ok", detail: "verdict=suspect" },
    },
    contentSha256: "abc",
    action: "flagged",
    actionNote: "",
    checkedAt: now,
    updatedAt: now,
  });

  const list = await app.inject({ method: "GET", url: "/api/admin/hosting/abuse-checks?status=suspicious&limit=10", headers });
  assert.equal(list.statusCode, 200, list.body);
  const payload = list.json();
  assert.equal(payload.total, 1);
  assert.equal(payload.checks[0]?.siteId, "site-flagged");
  assert.equal(payload.checks[0]?.findings[0]?.category, "illegal-content");

  const badQuery = await app.inject({ method: "GET", url: "/api/admin/hosting/abuse-checks?status=unknown", headers });
  assert.equal(badQuery.statusCode, 400);

  const single = await app.inject({ method: "GET", url: "/api/admin/hosting/abuse-checks/site-flagged", headers });
  assert.equal(single.statusCode, 200, single.body);
  assert.equal(single.json().check.action, "flagged");
  assert.match(String(single.headers["cache-control"] ?? ""), /no-store/);

  const missing = await app.inject({ method: "GET", url: "/api/admin/hosting/abuse-checks/nope", headers });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().code, "ABUSE_CHECK_NOT_FOUND");
});

test("ручной запуск проверяет активный релиз и требует его наличия", async () => {
  const user = await createUser("manual-run@example.test", "manual-run-password-123");
  const project = await createProject("Ручная проверка", undefined, user.id, { node: process.env.WEBNESTDEV_NODE_ID });
  const site = await createSite({ projectId: project.id, userId: user.id, nodeId: process.env.WEBNESTDEV_NODE_ID as string, slug: "manual-run-site" });
  const started = await beginPublish({ siteId: site.id, userId: user.id, kind: "instant-site", nodeId: process.env.WEBNESTDEV_NODE_ID as string });
  const dir = hostingReleaseDir(site.slug, started.release.id);
  await ensureSiteLayout(site.slug);
  await mkdir(dir, { recursive: true });
  const html = "<html><body><p>Чистый сайт для ручной проверки.</p></body></html>";
  await writeFile(path.join(dir, "index.html"), html);
  await switchCurrent(site.slug, started.release.id);
  await finishPublish({
    siteId: site.id,
    releaseId: started.release.id,
    userId: user.id,
    kind: "instant-site",
    bytes: html.length,
    files: 1,
    sha256: createHash("sha256").update(html).digest("hex"),
    manifestJson: JSON.stringify({ files: [] }),
  });

  const run = await app.inject({ method: "POST", url: "/api/admin/hosting/abuse-checks/" + site.id + "/run", headers });
  assert.equal(run.statusCode, 200, run.body);
  assert.equal(run.json().check.status, "clean");
  assert.equal(run.json().check.action, "none");

  const absent = await app.inject({ method: "POST", url: "/api/admin/hosting/abuse-checks/no-such-site/run", headers });
  assert.equal(absent.statusCode, 404);
  assert.equal(absent.json().code, "NO_ACTIVE_RELEASE");
});
