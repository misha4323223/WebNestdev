import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import cookie from "@fastify/cookie";

/**
 * API-тест витрины: карточка включается только у опубликованного сайта, чужой проект
 * закрыт, публичный список показывает лишь одобренные и живые сайты, а снятие с
 * публикации, скрытие и удаление сразу убирают карточку с витрины. Отдельный тест проверяет
 * модерацию из внешней админки: список, скрытие с причиной, возврат и премодерацию.
 */
const root = await mkdtemp(path.join(tmpdir(), "webnestdev-showcase-api-"));
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
process.env.WEBNESTDEV_SITES_DIR = path.join(root, "sites");
process.env.WEBNESTDEV_SANDBOX_DIR = path.join(root, "sandboxes");
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_NODE_ID = "api-test-node";
process.env.WEBNESTDEV_SHOWCASE_SCREENSHOTS = "0";
process.env.HOSTING_ENABLED = "1";
delete process.env.DATABASE_URL;

const { createUser, createSession } = await import("../auth/auth-store.js");
const { createProject } = await import("../project-store.js");
const { registerHostingRoutes } = await import("../routes/hosting.js");
const { registerShowcaseRoutes } = await import("./routes.js");
const { setShowcaseCoverCaptureForTests, waitForShowcaseCoverTasksForTests } = await import("./cover.js");
const { getShowcaseEntryBySite, setShowcaseEntryStatus } = await import("./store.js");
const { saveShowcaseSettings } = await import("./settings.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");
const store = await import("../hosting/site-store.js");

after(async () => {
  setShowcaseCoverCaptureForTests(null);
  await rm(root, { recursive: true, force: true });
});

let counter = 0;

async function fixture() {
  const owner = await createUser("showcase-" + ++counter + "@example.test", "showcase-password-123");
  const stranger = await createUser("showcase-other-" + ++counter + "@example.test", "showcase-password-123");
  const project = await createProject("Кофейня Зерно", undefined, owner.id);
  const app = Fastify();
  await app.register(cookie);
  await registerHostingRoutes(app);
  await registerShowcaseRoutes(app);
  await app.ready();
  return {
    app,
    projectId: project.id,
    ownerId: owner.id,
    ownerEmail: owner.email,
    ownerHeaders: { cookie: "webnestdev_session=" + (await createSession(owner.id)).id },
    strangerHeaders: { cookie: "webnestdev_session=" + (await createSession(stranger.id)).id },
  };
}

async function publish(projectId: string, ownerId: string) {
  const site = await store.getSiteByProject(projectId);
  assert.ok(site, "сайт должен существовать");
  const started = await store.beginPublish({ siteId: site.id, userId: ownerId, kind: "instant-site", nodeId: "api-test-node" });
  await store.finishPublish({
    siteId: site.id,
    releaseId: started.release.id,
    userId: ownerId,
    kind: "instant-site",
    bytes: 20,
    files: 1,
    sha256: started.release.id,
    manifestJson: "{}",
  });
  return site;
}

test("витрина: карточка включается только у опубликованного сайта, обложка и публичный список", async () => {
  const { app, projectId, ownerId, ownerHeaders, strangerHeaders } = await fixture();
  try {
    const created = await app.inject({ method: "POST", url: "/api/projects/" + projectId + "/hosting", headers: ownerHeaders });
    assert.equal(created.statusCode, 201);
    const site = created.json().site as { id: string; slug: string };

    const before = await app.inject({ method: "GET", url: "/api/projects/" + projectId + "/showcase", headers: ownerHeaders });
    assert.equal(before.statusCode, 200);
    assert.equal(before.json().live, false);
    assert.equal(before.json().entry, null);
    assert.equal(before.json().url, null);
    assert.equal(before.json().defaults.title, "Кофейня Зерно");

    const early = await app.inject({
      method: "PUT",
      url: "/api/projects/" + projectId + "/showcase",
      headers: ownerHeaders,
      payload: { title: "Кофейня Зерно" },
    });
    assert.equal(early.statusCode, 409);
    assert.equal(early.json().code, "SITE_NOT_LIVE");

    await publish(projectId, ownerId);

    const empty = await app.inject({ method: "GET", url: "/api/showcase/sites" });
    assert.equal(empty.statusCode, 200);
    assert.deepEqual(empty.json().entries, []);

    setShowcaseCoverCaptureForTests(async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const saved = await app.inject({
      method: "PUT",
      url: "/api/projects/" + projectId + "/showcase",
      headers: ownerHeaders,
      payload: { title: "  Кофейня Зерно  ", summary: " Кофе и выпечка каждый день ", category: "shop", authorName: " Аня " },
    });
    assert.equal(saved.statusCode, 200);
    const entry = saved.json().entry as { title: string; summary: string; category: string; authorName: string; status: string };
    assert.equal(entry.title, "Кофейня Зерно");
    assert.equal(entry.summary, "Кофе и выпечка каждый день");
    assert.equal(entry.category, "shop");
    assert.equal(entry.authorName, "Аня");
    assert.equal(entry.status, "approved");
    assert.equal(saved.json().live, true);
    assert.equal(saved.json().url, "https://" + site.slug + ".host.nestdev.ru");

    await waitForShowcaseCoverTasksForTests();
    const withCover = await app.inject({ method: "GET", url: "/api/projects/" + projectId + "/showcase", headers: ownerHeaders });
    const coverUrl = withCover.json().entry.coverUrl as string;
    assert.match(coverUrl, new RegExp("^/api/showcase/cover/" + site.id + "\\?v=\\d+$"));

    const cover = await app.inject({ method: "GET", url: coverUrl });
    assert.equal(cover.statusCode, 200);
    assert.equal(cover.headers["content-type"], "image/jpeg");
    assert.deepEqual(cover.rawPayload, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const publicList = await app.inject({ method: "GET", url: "/api/showcase/sites" });
    assert.equal(publicList.statusCode, 200);
    assert.equal(publicList.json().entries.length, 1);
    assert.deepEqual(publicList.json().entries[0], {
      siteId: site.id,
      title: "Кофейня Зерно",
      summary: "Кофе и выпечка каждый день",
      category: "shop",
      authorName: "Аня",
      coverUrl,
      url: "https://" + site.slug + ".host.nestdev.ru",
      updatedAt: withCover.json().entry.updatedAt,
    });

    const badTitle = await app.inject({
      method: "PUT",
      url: "/api/projects/" + projectId + "/showcase",
      headers: ownerHeaders,
      payload: { title: "x" },
    });
    assert.equal(badTitle.statusCode, 400);
    assert.equal(badTitle.json().code, "INVALID_SHOWCASE");

    const foreignRead = await app.inject({ method: "GET", url: "/api/projects/" + projectId + "/showcase", headers: strangerHeaders });
    assert.equal(foreignRead.statusCode, 404);
    const foreignPut = await app.inject({
      method: "PUT",
      url: "/api/projects/" + projectId + "/showcase",
      headers: strangerHeaders,
      payload: { title: "Чужой сайт" },
    });
    assert.equal(foreignPut.statusCode, 404);
    const foreignDelete = await app.inject({ method: "DELETE", url: "/api/projects/" + projectId + "/showcase", headers: strangerHeaders });
    assert.equal(foreignDelete.statusCode, 404);

    // Правка текста сохраняет карточку и обложку, публичный список отдаёт новый текст.
    const edited = await app.inject({
      method: "PUT",
      url: "/api/projects/" + projectId + "/showcase",
      headers: ownerHeaders,
      payload: { title: "Зерно", summary: "Свежая обжарка", category: "site" },
    });
    assert.equal(edited.statusCode, 200);
    assert.equal(edited.json().entry.title, "Зерно");
    assert.equal(edited.json().entry.status, "approved");
    assert.equal(edited.json().entry.coverUrl, coverUrl);
    assert.equal((await app.inject({ method: "GET", url: "/api/showcase/sites" })).json().entries[0].title, "Зерно");

    const anonymous = await app.inject({ method: "GET", url: "/api/projects/" + projectId + "/showcase" });
    assert.equal(anonymous.statusCode, 401);
  } finally {
    setShowcaseCoverCaptureForTests(null);
    await app.close();
  }
});

test("витрина: снятие с публикации, скрытие админом и удаление убирают карточку", async () => {
  const { app, projectId, ownerId, ownerHeaders } = await fixture();
  try {
    await app.inject({ method: "POST", url: "/api/projects/" + projectId + "/hosting", headers: ownerHeaders });
    const site = await publish(projectId, ownerId);
    setShowcaseCoverCaptureForTests(async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const saved = await app.inject({
      method: "PUT",
      url: "/api/projects/" + projectId + "/showcase",
      headers: ownerHeaders,
      payload: { title: "Зерно", summary: "", category: "site", authorName: "" },
    });
    assert.equal(saved.statusCode, 200);
    await waitForShowcaseCoverTasksForTests();
    // В общем JSON-хранилище могут быть карточки других тестов: проверяем свой сайт.
    const isPublic = async () => {
      const list = await app.inject({ method: "GET", url: "/api/showcase/sites" });
      return (list.json().entries as Array<{ siteId: string }>).some(item => item.siteId === site.id);
    };
    assert.equal(await isPublic(), true);

    // Снятие с публикации скрывает карточку и закрывает включение до новой публикации.
    await store.unpublishSite(site.id);
    assert.equal(await isPublic(), false);
    const state = await app.inject({ method: "GET", url: "/api/projects/" + projectId + "/showcase", headers: ownerHeaders });
    assert.equal(state.json().live, false);
    assert.equal(state.json().url, null);
    assert.ok(state.json().entry, "запись владельца сохраняется до явного выключения");
    const refused = await app.inject({
      method: "PUT",
      url: "/api/projects/" + projectId + "/showcase",
      headers: ownerHeaders,
      payload: { title: "Зерно" },
    });
    assert.equal(refused.statusCode, 409);
    assert.equal(refused.json().code, "SITE_NOT_LIVE");

    // После повторной публикации карточка возвращается без повторного включения.
    await publish(projectId, ownerId);
    assert.equal(await isPublic(), true);

    // Скрытие администратором: карточки нет в публичном списке, правка владельца статус не меняет.
    const hidden = await setShowcaseEntryStatus(site.id, "hidden");
    assert.equal(hidden?.status, "hidden");
    assert.equal(await isPublic(), false);
    const editHidden = await app.inject({
      method: "PUT",
      url: "/api/projects/" + projectId + "/showcase",
      headers: ownerHeaders,
      payload: { title: "Зерно 2", summary: "Новый текст", category: "shop" },
    });
    assert.equal(editHidden.statusCode, 200);
    assert.equal(editHidden.json().entry.status, "hidden");
    assert.equal(await isPublic(), false);

    await setShowcaseEntryStatus(site.id, "approved");
    assert.equal(await isPublic(), true);

    // Админские маршруты без сессии администратора закрыты.
    const adminList = await app.inject({ method: "GET", url: "/api/admin/showcase" });
    assert.equal(adminList.statusCode, 401);
    const adminStatus = await app.inject({
      method: "POST",
      url: "/api/admin/showcase/" + site.id + "/status",
      payload: { status: "hidden" },
    });
    assert.equal(adminStatus.statusCode, 401);

    // Явное выключение владельцем удаляет запись.
    const removed = await app.inject({ method: "DELETE", url: "/api/projects/" + projectId + "/showcase", headers: ownerHeaders });
    assert.equal(removed.statusCode, 200);
    assert.equal(removed.json().entry, null);
    assert.equal(removed.json().live, true);
    assert.equal(await isPublic(), false);
    assert.equal(await getShowcaseEntryBySite(site.id), null);
    assert.equal((await app.inject({ method: "GET", url: "/api/showcase/cover/" + site.id })).statusCode, 404, "после выключения обложка недоступна");

    const missingCover = await app.inject({ method: "GET", url: "/api/showcase/cover/no-such-site" });
    assert.equal(missingCover.statusCode, 404);
    const badCover = await app.inject({ method: "GET", url: "/api/showcase/cover/..%2F..%2Fetc%2Fpasswd" });
    assert.notEqual(badCover.statusCode, 200);
  } finally {
    setShowcaseCoverCaptureForTests(null);
    await app.close();
  }
});

test("витрина: модерация из админки — список, скрытие с причиной и премодерация", async () => {
  const { app, projectId, ownerId, ownerEmail, ownerHeaders } = await fixture();
  const owner2 = await createUser("showcase-pre-owner-" + ++counter + "@example.test", "showcase-password-123");
  const project2 = await createProject("Премодерация", undefined, owner2.id);
  const owner2Headers = { cookie: "webnestdev_session=" + (await createSession(owner2.id)).id };
  const admin = await createAdmin("showcase-admin-" + ++counter + "@example.test", "admin-password-123");
  const adminSession = await createAdminSession(admin.id);
  const adminHeaders = { authorization: "Bearer " + adminSession.token };
  const isPublic = async (siteId: string) => {
    const list = await app.inject({ method: "GET", url: "/api/showcase/sites" });
    return (list.json().entries as Array<{ siteId: string }>).some(item => item.siteId === siteId);
  };
  try {
    await app.inject({ method: "POST", url: "/api/projects/" + projectId + "/hosting", headers: ownerHeaders });
    const site = await publish(projectId, ownerId);
    setShowcaseCoverCaptureForTests(async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const saved = await app.inject({
      method: "PUT",
      url: "/api/projects/" + projectId + "/showcase",
      headers: ownerHeaders,
      payload: { title: "Зерно", summary: "Кофе", category: "shop", authorName: "Аня" },
    });
    assert.equal(saved.statusCode, 200);
    assert.equal(saved.json().entry.status, "approved");
    await waitForShowcaseCoverTasksForTests();
    assert.equal(await isPublic(site.id), true);

    // Без токена админки маршруты закрыты.
    assert.equal((await app.inject({ method: "GET", url: "/api/admin/showcase" })).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: "/api/admin/showcase/settings" })).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url: "/api/admin/showcase/" + site.id + "/status", payload: { status: "hidden" } })).statusCode, 401);

    // Список для админки: счётчики, поиск, владелец, сайт и проект.
    const list = await app.inject({
      method: "GET",
      url: "/api/admin/showcase?status=approved&q=" + encodeURIComponent("Зерно"),
      headers: adminHeaders,
    });
    assert.equal(list.statusCode, 200);
    const listJson = list.json();
    assert.equal(listJson.settings.mode, "post");
    assert.ok(listJson.counts.approved >= 1);
    assert.ok(listJson.counts.all >= listJson.counts.approved);
    const found = (listJson.entries as Array<Record<string, any>>).find(item => item.siteId === site.id);
    assert.ok(found, "карточка должна быть в списке админки");
    assert.equal(found.owner.email, ownerEmail);
    assert.equal(found.site.slug, site.slug);
    assert.equal(found.site.live, true);
    assert.equal(found.site.url, "https://" + site.slug + ".host.nestdev.ru");
    assert.equal(found.project.name, "Кофейня Зерно");
    assert.equal(found.moderationNote, "");
    const detail = await app.inject({ method: "GET", url: "/api/admin/showcase/" + site.id, headers: adminHeaders });
    assert.equal(detail.statusCode, 200);
    assert.equal(detail.json().entry.siteId, site.id);
    assert.equal((await app.inject({ method: "GET", url: "/api/admin/showcase/no-such-site", headers: adminHeaders })).statusCode, 404);

    // Скрытие с причиной: карточка уходит с витрины, владелец видит причину, правка её не стирает.
    const hidden = await app.inject({
      method: "POST",
      url: "/api/admin/showcase/" + site.id + "/status",
      headers: adminHeaders,
      payload: { status: "hidden", reason: "  Сайт не открывается  " },
    });
    assert.equal(hidden.statusCode, 200);
    assert.equal(hidden.json().entry.status, "hidden");
    assert.equal(hidden.json().entry.moderationNote, "Сайт не открывается");
    assert.equal(await isPublic(site.id), false);
    const ownerView = await app.inject({ method: "GET", url: "/api/projects/" + projectId + "/showcase", headers: ownerHeaders });
    assert.equal(ownerView.json().entry.moderationNote, "Сайт не открывается");
    const editHidden = await app.inject({
      method: "PUT",
      url: "/api/projects/" + projectId + "/showcase",
      headers: ownerHeaders,
      payload: { title: "Зерно 2", summary: "Новый текст", category: "site" },
    });
    assert.equal(editHidden.statusCode, 200);
    assert.equal(editHidden.json().entry.status, "hidden");
    assert.equal(editHidden.json().entry.moderationNote, "Сайт не открывается");
    assert.equal(await isPublic(site.id), false);

    // Неверный статус, длинная причина и несуществующая карточка отклоняются.
    const badStatus = await app.inject({
      method: "POST",
      url: "/api/admin/showcase/" + site.id + "/status",
      headers: adminHeaders,
      payload: { status: "deleted" },
    });
    assert.equal(badStatus.statusCode, 400);
    const longReason = await app.inject({
      method: "POST",
      url: "/api/admin/showcase/" + site.id + "/status",
      headers: adminHeaders,
      payload: { status: "hidden", reason: "x".repeat(301) },
    });
    assert.equal(longReason.statusCode, 400);
    const missing = await app.inject({
      method: "POST",
      url: "/api/admin/showcase/no-such-site/status",
      headers: adminHeaders,
      payload: { status: "hidden" },
    });
    assert.equal(missing.statusCode, 404);

    // Возврат на витрину стирает причину и снова показывает карточку.
    const approved = await app.inject({
      method: "POST",
      url: "/api/admin/showcase/" + site.id + "/status",
      headers: adminHeaders,
      payload: { status: "approved" },
    });
    assert.equal(approved.statusCode, 200);
    assert.equal(approved.json().entry.status, "approved");
    assert.equal(approved.json().entry.moderationNote, "");
    assert.equal(await isPublic(site.id), true);

    // Премодерация: новая карточка ждёт одобрения и на витрину не попадает.
    const badMode = await app.inject({ method: "POST", url: "/api/admin/showcase/settings", headers: adminHeaders, payload: { mode: "later" } });
    assert.equal(badMode.statusCode, 400);
    const pre = await app.inject({ method: "POST", url: "/api/admin/showcase/settings", headers: adminHeaders, payload: { mode: "pre" } });
    assert.equal(pre.statusCode, 200);
    assert.equal(pre.json().settings.mode, "pre");
    const preRead = await app.inject({ method: "GET", url: "/api/admin/showcase/settings", headers: adminHeaders });
    assert.equal(preRead.json().settings.mode, "pre");

    await app.inject({ method: "POST", url: "/api/projects/" + project2.id + "/hosting", headers: owner2Headers });
    const site2 = await publish(project2.id, owner2.id);
    const saved2 = await app.inject({
      method: "PUT",
      url: "/api/projects/" + project2.id + "/showcase",
      headers: owner2Headers,
      payload: { title: "Фото", summary: "", category: "site", authorName: "" },
    });
    assert.equal(saved2.statusCode, 200);
    assert.equal(saved2.json().entry.status, "pending");
    assert.equal(await isPublic(site2.id), false);
    const pendingList = await app.inject({ method: "GET", url: "/api/admin/showcase?status=pending", headers: adminHeaders });
    assert.equal(pendingList.statusCode, 200);
    assert.ok((pendingList.json().entries as Array<{ siteId: string }>).some(item => item.siteId === site2.id));
    assert.equal(pendingList.json().settings.mode, "pre");
    await waitForShowcaseCoverTasksForTests();

    const approvePending = await app.inject({
      method: "POST",
      url: "/api/admin/showcase/" + site2.id + "/status",
      headers: adminHeaders,
      payload: { status: "approved" },
    });
    assert.equal(approvePending.statusCode, 200);
    assert.equal(approvePending.json().entry.status, "approved");
    assert.equal(await isPublic(site2.id), true);
  } finally {
    setShowcaseCoverCaptureForTests(null);
    await saveShowcaseSettings({ mode: "post" }).catch(() => undefined);
    await app.close();
  }
});
