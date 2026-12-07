import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Удаление аккаунта и массовый перенос проектов проверяются на живых маршрутах: админка
 * вызывает именно их, а не отдельные функции. Главное здесь — что удаление не проходит под
 * активной работой (409 с блокерами), что режим `account` оставляет проекты платформе, а
 * `account_and_data` убирает их и ставит уборку файлов в очередь, и что перенос на узел не
 * роняет весь запрос из-за одного занятого проекта.
 *
 * Окружение выставляется до импорта: хранилища читают тип и каталог при загрузке.
 */
process.env.WEBNESTDEV_STORAGE = "json";
const root = await mkdtemp(path.join(tmpdir(), "admin-user-lifecycle-"));
process.env.WEBNESTDEV_DATA_DIR = root;
process.env.WEBNESTDEV_SANDBOX_DIR = path.join(root, "sandboxes");
process.env.WEBNESTDEV_SANDBOX_HOST_DIR = process.env.WEBNESTDEV_SANDBOX_DIR;
// Узлы в тесте — обычные записи реестра: без общего каталога размещение откажется создавать
// проект на «удалённой» ноде, и проверка переноса упадёт на подготовке данных.
process.env.WEBNESTDEV_SHARED_SANDBOX = "1";

const Fastify = (await import("fastify")).default;
const { registerAdminUserDeletionRoutes } = await import("./admin-user-deletion.js");
const { registerAdminUserNodeRoutes } = await import("./admin-user-node.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");
const { createSession, createUser, getSession, getUser } = await import("../auth/auth-store.js");
const { createProject, getProject, listProjects } = await import("../project-store.js");
const { beginRun, endRun } = await import("../agent/active-runs.js");
const { setPreview, removePreview } = await import("../preview/preview-store.js");
const { upsertNode } = await import("../nodes/node-store.js");
const { PLATFORM_OWNER_ID } = await import("../account/platform-owner.js");
const { listAudit } = await import("../security/audit-journal.js");

const app = Fastify();
await registerAdminUserDeletionRoutes(app);
await registerAdminUserNodeRoutes(app);
await app.ready();

const admin = await createAdmin("lifecycle-admin@example.test", "correct-horse-battery");
const adminSession = await createAdminSession(admin.id);
const auth = { authorization: "Bearer " + adminSession.token };
const PASSWORD = "user-password-123";

test.after(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

let counter = 0;
async function makeUser() {
  counter += 1;
  return createUser("lifecycle-" + counter + "@example.test", PASSWORD);
}

const preview = async (id: string) =>
  await app.inject({ method: "GET", url: "/api/admin/users/" + id + "/deletion-preview", headers: auth });

const remove = async (id: string, body: Record<string, unknown>) =>
  await app.inject({ method: "POST", url: "/api/admin/users/" + id + "/delete", headers: auth, payload: body });

const move = async (id: string, body: Record<string, unknown>) =>
  await app.inject({ method: "POST", url: "/api/admin/users/" + id + "/projects/node", headers: auth, payload: body });

async function node(id: string, status: "online" | "offline") {
  const now = new Date().toISOString();
  return upsertNode({
    id,
    address: "10.0.0.9:4000",
    apiAddress: "",
    workspaceMode: "shared",
    status,
    memoryTotalMb: 8192,
    memoryUsedMb: 1024,
    containers: 0,
    diskTotalMb: 100_000,
    diskFreeMb: 80_000,
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
  });
}

test("предпросмотр считает проекты и не пишет журнал", async () => {
  const user = await makeUser();
  await createProject("Первый", undefined, user.id);
  await createProject("Второй", undefined, user.id);
  await createSession(user.id);

  const response = await preview(user.id);
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.user.email, user.email);
  assert.equal(body.counts.projects, 2);
  assert.equal(body.counts.sessions, 1);
  assert.equal(body.canDelete, true);
  assert.deepEqual(body.blockers, []);

  const audit = await listAudit({ limit: 5 });
  assert.equal(audit.filter(entry => entry.action === "user.deleted").length, 0);
});

test("удаление требует подтверждения, режима и чужого id", async () => {
  const user = await makeUser();

  const anonymous = await app.inject({ method: "POST", url: "/api/admin/users/" + user.id + "/delete", payload: { confirm: true, mode: "account" } });
  assert.equal(anonymous.statusCode, 401);

  assert.equal((await remove(user.id, { mode: "account" })).statusCode, 400);
  assert.equal((await remove(user.id, { confirm: true })).statusCode, 400);
  // Строгая схема: лишнее поле — отказ, а не «сделаем заодно и это».
  assert.equal((await remove(user.id, { confirm: true, mode: "account", keepData: true })).statusCode, 400);

  const self = await remove(admin.id, { confirm: true, mode: "account" });
  assert.equal(self.statusCode, 403);
  assert.equal(self.json().code, "SELF_DELETE_FORBIDDEN");
});

test("живой предпросмотр блокирует удаление ответом 409 с блокерами", async () => {
  const user = await makeUser();
  const project = await createProject("Под предпросмотром", undefined, user.id);
  setPreview({ mode: "container", containerId: "preview-c1", port: 3001, host: "127.0.0.1", projectId: project.id, startedAt: Date.now(), lastUsedAt: Date.now(), ownerUserId: user.id });
  try {
    const shown = await preview(user.id);
    assert.equal(shown.json().canDelete, false);
    assert.equal(shown.json().blockers[0].code, "ACTIVE_PREVIEWS");

    const blocked = await remove(user.id, { confirm: true, mode: "account_and_data" });
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().code, "USER_BUSY");
    assert.equal(blocked.json().blockers[0].code, "ACTIVE_PREVIEWS");
    assert.notEqual(await getProject(project.id), null, "проект не тронут, пока идёт предпросмотр");
  } finally {
    removePreview(project.id);
  }
});

test("режим account оставляет проекты и передаёт их платформе", async () => {
  const user = await makeUser();
  const project = await createProject("Живёт дальше", undefined, user.id);
  const session = await createSession(user.id);

  const response = await remove(user.id, { confirm: true, mode: "account", reason: "потерян доступ к почте" });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.ok, true);
  assert.equal(body.mode, "account");
  assert.equal(body.queued, false);
  assert.equal(body.jobId, null);
  assert.equal(body.deleted.sessions, 1);

  assert.equal(await getUser(user.id), null, "вход удалён");
  assert.equal(await getSession(session.id), null, "сессия отозвана");
  assert.equal((await getProject(project.id))?.userId, PLATFORM_OWNER_ID, "проект перешёл платформе");
  assert.equal((await listProjects(PLATFORM_OWNER_ID)).some(item => item.id === project.id), true);

  const audit = await listAudit({ action: "user.deleted", limit: 5 });
  assert.equal(audit[0]?.target, user.id);
  assert.equal(audit[0]?.details.mode, "account");
});

test("режим account_and_data удаляет проект и ставит уборку файлов в очередь", async () => {
  const user = await makeUser();
  const project = await createProject("Удаляется", undefined, user.id);

  const response = await remove(user.id, { confirm: true, mode: "account_and_data" });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.deleted.projects, 1);
  assert.equal(body.queued, true);
  assert.ok(body.jobId, "фоновая уборка получила id задания");

  assert.equal(await getProject(project.id), null, "проект удалён");
  assert.equal(await getUser(user.id), null, "аккаунт удалён");

  // Повторный вызов на удалённом id — понятный 404, а не 500.
  const again = await remove(user.id, { confirm: true, mode: "account" });
  assert.equal(again.statusCode, 404);
  assert.equal(again.json().code, "USER_NOT_FOUND");
});

test("перенос на узел: занятый проект остаётся, остальные переезжают", async () => {
  // Проекты создаются до появления узла: иначе размещение сразу поставит их на новый узел,
  // и перенос будет пустым (проект уже там).
  const user = await makeUser();
  const busy = await createProject("Занятый", undefined, user.id);
  const free = await createProject("Свободный", undefined, user.id);
  const target = await node("node-b", "online");

  beginRun(busy.id);
  try {
    const response = await move(user.id, { confirm: true, node: target.id, projectIds: [busy.id, free.id] });
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.moved.map((item: { id: string }) => item.id), [free.id]);
    assert.equal(body.failed.length, 1);
    assert.equal(body.failed[0].id, busy.id);
    assert.equal((await getProject(free.id))?.node, target.id);
    assert.notEqual((await getProject(busy.id))?.node, target.id);
  } finally {
    endRun(busy.id);
  }

  const audit = await listAudit({ action: "user.projects.node", limit: 5 });
  assert.equal(audit[0]?.target, user.id);
  assert.equal(audit[0]?.details.node, target.id);
});

test("перенос не начинается, если узел не online", async () => {
  const user = await makeUser();
  const project = await createProject("Остаётся", undefined, user.id);
  const offline = await node("node-offline", "offline");

  const response = await move(user.id, { confirm: true, node: offline.id, projectIds: [project.id] });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().code, "NODE_NOT_ONLINE");
  assert.notEqual((await getProject(project.id))?.node, offline.id);
});

test("чужой проект в списке отменяет перенос", async () => {
  const owner = await makeUser();
  const other = await makeUser();
  const own = await createProject("Свой", undefined, owner.id);
  const foreign = await createProject("Чужой", undefined, other.id);
  const target = await node("node-c", "online");

  const response = await move(owner.id, { confirm: true, node: target.id, projectIds: [own.id, foreign.id] });
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().code, "PROJECT_NOT_OWNED");
  assert.notEqual((await getProject(own.id))?.node, target.id, "ни один проект не переехал");
  assert.notEqual((await getProject(foreign.id))?.node, target.id);
});
