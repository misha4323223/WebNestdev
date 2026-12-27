import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Совместный доступ: роли, приглашения по ссылке, присутствие, версия файла и замок операций.
 * Проверяется живьём через HTTP-маршруты с настоящими сессиями, без Docker и внешних сервисов.
 */
const root = await mkdtemp(path.join(tmpdir(), "wnd-collab-"));
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
process.env.WEBNESTDEV_SITES_DIR = path.join(root, "sites");
process.env.WEBNESTDEV_SANDBOX_DIR = path.join(root, "sandboxes");
delete process.env.DATABASE_URL;

const Fastify = (await import("fastify")).default;
const cookie = (await import("@fastify/cookie")).default;
const { createUser, createSession } = await import("../auth/auth-store.js");
const { createProject, getProject, listProjects, createConversation, appendConversationMessages, getConversation } = await import("../project-store.js");
const { grantSubscription } = await import("../billing/store.js");
const { sandboxRootPath } = await import("../sandbox/config.js");
const { registerProjectRoutes } = await import("../routes/projects.js");
const { registerWorkspaceRoutes } = await import("../routes/workspace.js");
const { registerQuestionRoutes } = await import("../routes/questions.js");
const { registerCollaborationRoutes } = await import("./routes.js");
const { listMembers, listProjectInvites } = await import("./store.js");
const { roleForProject } = await import("./access-core.js");
const {
  resetCollaborationRuntimeForTests,
  tryAcquireProjectOperation,
  getProjectOperation,
  touchPresence,
  listPresence,
} = await import("./presence.js");

const app = Fastify();
await app.register(cookie);
await registerProjectRoutes(app);
await registerWorkspaceRoutes(app);
await registerQuestionRoutes(app);
await registerCollaborationRoutes(app);
await app.ready();

test.after(async () => {
  await app.close();
});

let counter = 0;
async function makeUser(prefix = "collab") {
  counter += 1;
  return createUser(prefix + "-" + counter + "@example.test", "user-password-123");
}
async function headersFor(userId: string) {
  return { cookie: "webnestdev_session=" + (await createSession(userId)).id };
}

test("роли, приглашения, присутствие, версия файла и замок операций", async () => {
  resetCollaborationRuntimeForTests();
  const owner = await makeUser("owner");
  const editor = await makeUser("editor");
  const viewer = await makeUser("viewer");
  const invited = await makeUser("invited");
  const invited2 = await makeUser("invited2");
  const stranger = await makeUser("stranger");
  const ownerHeaders = await headersFor(owner.id);
  const editorHeaders = await headersFor(editor.id);
  const viewerHeaders = await headersFor(viewer.id);
  const strangerHeaders = await headersFor(stranger.id);

  const project = await createProject("Общий проект", undefined, owner.id);
  assert.equal(await roleForProject(project, owner.id), "owner");
  assert.equal(await roleForProject(project, editor.id), null);
  assert.equal(await roleForProject(project, stranger.id), null);
  const base = "/api/projects/" + project.id;
  const sandbox = sandboxRootPath(project.id);
  await mkdir(sandbox, { recursive: true });
  await writeFile(path.join(sandbox, "src.ts"), "export const value = 1;\n");

  // Чужой проект отвечает 404, а не 403.
  assert.equal((await app.inject({ method: "GET", url: base + "/collaboration", headers: strangerHeaders })).statusCode, 404);
  assert.equal((await app.inject({ method: "GET", url: base, headers: strangerHeaders })).statusCode, 404);

  // Владелец добавляет редактора и наблюдателя по почте.
  const addEditor = await app.inject({ method: "POST", url: base + "/collaboration/members", headers: ownerHeaders, payload: { email: editor.email, role: "editor" } });
  assert.equal(addEditor.statusCode, 200);
  assert.equal(addEditor.json().members.length, 2);
  const addViewer = await app.inject({ method: "POST", url: base + "/collaboration/members", headers: ownerHeaders, payload: { email: viewer.email, role: "viewer" } });
  assert.equal(addViewer.statusCode, 200);
  assert.equal(addViewer.json().members.length, 3);
  assert.equal(await roleForProject(project, editor.id), "editor");
  assert.equal(await roleForProject(project, viewer.id), "viewer");

  // Приглашение с ограничением по почте: чужой аккаунт не может его принять.
  const inviteRes = await app.inject({ method: "POST", url: base + "/collaboration/invites", headers: ownerHeaders, payload: { role: "editor", email: invited.email } });
  assert.equal(inviteRes.statusCode, 201);
  const { token, url } = inviteRes.json();
  assert.match(url, /^\/invite\//);
  assert.ok(token.length > 20);
  const invitesFile = await readFile(path.join(process.env.WEBNESTDEV_DATA_DIR!, "collaboration", "invites.json"), "utf8");
  assert.ok(!invitesFile.includes(token), "сырой токен приглашения не должен храниться на диске");
  assert.ok(invitesFile.includes("sha256:"));

  const wrongEmail = await app.inject({ method: "POST", url: "/api/collaboration/invites/" + token + "/accept", headers: strangerHeaders });
  assert.equal(wrongEmail.statusCode, 403);
  assert.equal(wrongEmail.json().code, "INVITE_EMAIL_MISMATCH");
  const invitedHeaders = await headersFor(invited.id);
  const accepted = await app.inject({ method: "POST", url: "/api/collaboration/invites/" + token + "/accept", headers: invitedHeaders });
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.json().projectId, project.id);
  assert.equal(accepted.json().role, "editor");
  const reused = await app.inject({ method: "POST", url: "/api/collaboration/invites/" + token + "/accept", headers: invitedHeaders });
  assert.equal(reused.statusCode, 404);
  assert.equal(reused.json().code, "INVITE_INVALID");

  // Второе приглашение без почты принимает любой вошедший; роль — из приглашения.
  const openInvite = await app.inject({ method: "POST", url: base + "/collaboration/invites", headers: ownerHeaders, payload: { role: "viewer" } });
  assert.equal(openInvite.statusCode, 201);
  const invited2Headers = await headersFor(invited2.id);
  const accepted2 = await app.inject({ method: "POST", url: "/api/collaboration/invites/" + openInvite.json().token + "/accept", headers: invited2Headers });
  assert.equal(accepted2.statusCode, 200);
  assert.equal(accepted2.json().role, "viewer");

  // Список проектов и карточка проекта показывают роль и владельца.
  const editorProjects = await app.inject({ method: "GET", url: "/api/projects", headers: editorHeaders });
  const shared = editorProjects.json().projects.find((item: { id: string }) => item.id === project.id);
  assert.ok(shared);
  assert.equal(shared.accessRole, "editor");
  assert.equal(shared.shared, true);
  assert.equal(shared.ownerEmail, undefined, "почта владельца не попадает в JSON проекта");
  // Внутренние поля проекта не уходят в браузер: ключ бэкапа, узел, размер workspace.
  for (const hidden of ["snapshotKey", "snapshotAt", "userId", "node", "workspaceBytes", "workspaceEpoch", "workspaceMode", "github"]) {
    assert.equal(shared[hidden], undefined, "поле " + hidden + " не должно приходить в списке проектов");
  }
  assert.equal(shared.hasSnapshot, false, "клиент видит только признак наличия бэкапа");
  const viewerDetail = await app.inject({ method: "GET", url: base, headers: viewerHeaders });
  assert.equal(viewerDetail.statusCode, 200);
  assert.equal(viewerDetail.json().accessRole, "viewer");
  assert.equal(viewerDetail.json().ownerId, owner.id);
  assert.equal(viewerDetail.json().ownerEmail, undefined, "почта владельца не попадает в карточку проекта");
  assert.equal(viewerDetail.json().snapshotKey, undefined);
  assert.equal(viewerDetail.json().hasSnapshot, false);

  // Поиск по списку фильтрует в памяти: SQL-подобная строка просто ничего не находит.
  const searched = await app.inject({ method: "GET", url: "/api/projects?search=" + encodeURIComponent("Общий"), headers: editorHeaders });
  assert.equal(searched.statusCode, 200);
  assert.ok(searched.json().projects.some((item: { id: string }) => item.id === project.id));
  const injected = await app.inject({ method: "GET", url: "/api/projects?search=" + encodeURIComponent("' OR 1=1--"), headers: editorHeaders });
  assert.equal(injected.statusCode, 200);
  assert.deepEqual(injected.json().projects, [], "строка поиска не попадает в SQL и ничего не находит");

  // Наблюдатель читает файлы, но не меняет их; редактор меняет.
  const viewerFile = await app.inject({ method: "GET", url: base + "/file?path=src.ts", headers: viewerHeaders });
  assert.equal(viewerFile.statusCode, 200);
  assert.match(viewerFile.json().version, /^sha256:/);
  const viewerPut = await app.inject({ method: "PUT", url: base + "/file", headers: viewerHeaders, payload: { path: "src.ts", content: "нельзя" } });
  assert.equal(viewerPut.statusCode, 403);
  assert.equal(viewerPut.json().code, "VIEWER_READ_ONLY");
  const viewerPatch = await app.inject({ method: "PATCH", url: base, headers: viewerHeaders, payload: { name: "Нельзя" } });
  assert.equal(viewerPatch.statusCode, 403);
  assert.equal(viewerPatch.json().code, "VIEWER_READ_ONLY");

  const editorPatch = await app.inject({ method: "PATCH", url: base, headers: editorHeaders, payload: { name: "Общий проект 2" } });
  assert.equal(editorPatch.statusCode, 200);
  assert.equal(editorPatch.json().name, "Общий проект 2");
  assert.equal(editorPatch.json().accessRole, "editor");
  assert.equal(editorPatch.json().shared, true);

  const editorPut = await app.inject({ method: "PUT", url: base + "/file", headers: editorHeaders, payload: { path: "src.ts", content: "export const value = 2;\n" } });
  assert.equal(editorPut.statusCode, 200);

  // Версия файла: сохранение со старой версией отклоняется, содержимое не перезаписывается.
  const openedByOwner = await app.inject({ method: "GET", url: base + "/file?path=src.ts", headers: ownerHeaders });
  const ownerVersion = openedByOwner.json().version;
  const firstSave = await app.inject({ method: "PUT", url: base + "/file", headers: ownerHeaders, payload: { path: "src.ts", content: "export const value = 3;\n", baseVersion: ownerVersion } });
  assert.equal(firstSave.statusCode, 200);
  const nextVersion = firstSave.json().version;
  assert.notEqual(nextVersion, ownerVersion);

  const staleSave = await app.inject({ method: "PUT", url: base + "/file", headers: editorHeaders, payload: { path: "src.ts", content: "export const value = 4;\n", baseVersion: ownerVersion } });
  assert.equal(staleSave.statusCode, 409);
  assert.equal(staleSave.json().code, "FILE_CHANGED");
  assert.equal(staleSave.json().version, nextVersion);
  assert.equal(await readFile(path.join(sandbox, "src.ts"), "utf8"), "export const value = 3;\n");

  const freshSave = await app.inject({ method: "PUT", url: base + "/file", headers: editorHeaders, payload: { path: "src.ts", content: "export const value = 4;\n", baseVersion: nextVersion } });
  assert.equal(freshSave.statusCode, 200);
  assert.equal(await readFile(path.join(sandbox, "src.ts"), "utf8"), "export const value = 4;\n");

  // Присутствие: наблюдатель тоже отмечается онлайн, приглашения видит только владелец.
  const presence = await app.inject({ method: "POST", url: base + "/collaboration/presence", headers: viewerHeaders, payload: { activity: "viewing" } });
  assert.equal(presence.statusCode, 200);
  assert.ok(presence.json().online.some((person: { userId: string }) => person.userId === viewer.id));
  const ownerState = await app.inject({ method: "GET", url: base + "/collaboration", headers: ownerHeaders });
  assert.ok(ownerState.json().online.some((person: { userId: string }) => person.userId === viewer.id));
  const editorState = await app.inject({ method: "GET", url: base + "/collaboration", headers: editorHeaders });
  assert.deepEqual(editorState.json().invites, []);
  assert.equal(editorState.json().role, "editor");

  // Только владелец управляет участниками, приглашениями, переносом и удалением.
  const editorInvite = await app.inject({ method: "POST", url: base + "/collaboration/invites", headers: editorHeaders, payload: { role: "viewer" } });
  assert.equal(editorInvite.statusCode, 403);
  assert.equal(editorInvite.json().code, "OWNER_ONLY");
  const editorDelete = await app.inject({ method: "DELETE", url: base, headers: editorHeaders });
  assert.equal(editorDelete.statusCode, 403);
  assert.equal(editorDelete.json().code, "OWNER_ONLY");
  const editorRemove = await app.inject({ method: "DELETE", url: base + "/collaboration/members/" + viewer.id, headers: editorHeaders });
  assert.equal(editorRemove.statusCode, 403);
  assert.equal(editorRemove.json().code, "OWNER_ONLY");

  // Вопросы агента: наблюдатель не отвечает, редактор проходит проверку роли (вопроса нет — 404).
  const viewerAnswer = await app.inject({ method: "POST", url: base + "/questions/missing/answer", headers: viewerHeaders, payload: { selected: ["a"] } });
  assert.equal(viewerAnswer.statusCode, 403);
  assert.equal(viewerAnswer.json().code, "VIEWER_READ_ONLY");
  const editorAnswer = await app.inject({ method: "POST", url: base + "/questions/missing/answer", headers: editorHeaders, payload: { selected: ["a"] } });
  assert.equal(editorAnswer.statusCode, 404);

  // Замок операций: занятый агент не даёт запустить терминал и объясняет, кто занял.
  // Терминал — возможность тарифа «Команда», поэтому владельцу выдаётся подписка.
  await grantSubscription({ userId: owner.id, plan: "team", days: 30 });
  const lease = tryAcquireProjectOperation(project.id, "agent", { userId: owner.id, email: owner.email, role: "owner" });
  assert.ok(lease);
  assert.equal(tryAcquireProjectOperation(project.id, "terminal", { userId: editor.id, email: editor.email, role: "editor" }), null);
  const busy = await app.inject({ method: "POST", url: base + "/terminal", headers: editorHeaders, payload: { command: "echo hi" } });
  assert.equal(busy.statusCode, 409);
  assert.equal(busy.json().code, "PROJECT_OPERATION_BUSY");
  assert.equal(busy.json().operation.kind, "agent");
  assert.match(busy.json().error, /агент/i);
  const viewerTerminal = await app.inject({ method: "POST", url: base + "/terminal", headers: viewerHeaders, payload: { command: "echo hi" } });
  assert.equal(viewerTerminal.statusCode, 403);
  assert.equal(viewerTerminal.json().code, "VIEWER_READ_ONLY");
  lease!.release();
  assert.equal(getProjectOperation(project.id), null);

  // Участник может выйти сам; владелец выйти не может.
  const ownerLeave = await app.inject({ method: "POST", url: base + "/collaboration/leave", headers: ownerHeaders });
  assert.equal(ownerLeave.statusCode, 400);
  const leave = await app.inject({ method: "POST", url: base + "/collaboration/leave", headers: invited2Headers });
  assert.equal(leave.statusCode, 200);
  assert.equal(leave.json().left, true);
  assert.ok(!(await listMembers(project.id)).some(member => member.userId === invited2.id));

  // Перенос проекта новому владельцу очищает участников и приглашения: старые права не остаются.
  const target = await makeUser("target");
  const transfer = await app.inject({ method: "POST", url: base + "/transfer", headers: ownerHeaders, payload: { email: target.email, confirm: true } });
  assert.equal(transfer.statusCode, 200);
  assert.equal((await getProject(project.id))?.userId, target.id);
  assert.deepEqual(await listMembers(project.id), []);
  assert.deepEqual(await listProjectInvites(project.id), []);
  assert.equal((await app.inject({ method: "GET", url: base + "/file?path=src.ts", headers: editorHeaders })).statusCode, 404);
  assert.ok((await listProjects(target.id)).some(item => item.id === project.id));

  // Удаление проекта тоже убирает участников и приглашения.
  const second = await createProject("Удаляемый", undefined, target.id);
  const secondBase = "/api/projects/" + second.id;
  const targetHeaders = await headersFor(target.id);
  assert.equal((await app.inject({ method: "POST", url: secondBase + "/collaboration/members", headers: targetHeaders, payload: { email: editor.email, role: "editor" } })).statusCode, 200);
  const inviteForDelete = await app.inject({ method: "POST", url: secondBase + "/collaboration/invites", headers: targetHeaders, payload: { role: "viewer" } });
  assert.equal(inviteForDelete.statusCode, 201);
  assert.equal((await app.inject({ method: "DELETE", url: secondBase, headers: targetHeaders })).statusCode, 200);
  assert.deepEqual(await listMembers(second.id), []);
  assert.deepEqual(await listProjectInvites(second.id), []);
});

test("автор сообщения сохраняется в истории чата и не теряется при чтении", async () => {
  const user = await makeUser("author");
  const project = await createProject("Авторы", undefined, user.id);
  const chat = await createConversation(project.id, "Общий чат");
  await appendConversationMessages(chat.id, [
    { role: "user", content: "Привет от редактора", author: { id: "u-editor", email: "editor@example.test" } },
    { role: "assistant", content: "Готово" },
  ]);
  const stored = await getConversation(chat.id);
  const first = stored?.messages[0];
  assert.equal(first?.role, "user");
  assert.deepEqual(first?.role === "user" ? first.author : undefined, { id: "u-editor", email: "editor@example.test" });
  assert.equal((stored?.messages[1] as { author?: unknown }).author, undefined);
});

test("присутствие и замок операций живут по TTL и освобождаются", () => {
  resetCollaborationRuntimeForTests();
  const start = 1_000_000;
  touchPresence("p1", { userId: "u1", email: "u1@example.test", role: "editor", activity: "editing", file: "src.ts" }, start);
  assert.equal(listPresence("p1", start + 1000).length, 1);
  assert.equal(listPresence("p1", start + 46_000).length, 0);

  const lease = tryAcquireProjectOperation("p1", "terminal", { userId: "u1", email: "u1@example.test", role: "editor" }, start);
  assert.ok(lease);
  assert.ok(getProjectOperation("p1", start + 1000));
  assert.equal(getProjectOperation("p1", start + 5 * 60 * 60 * 1000), null);
  lease!.release();
  assert.equal(getProjectOperation("p1", start + 1000), null);
  const again = tryAcquireProjectOperation("p1", "agent", { userId: "u2", email: "u2@example.test", role: "owner" }, start + 2000);
  assert.ok(again);
  again!.release();
});
