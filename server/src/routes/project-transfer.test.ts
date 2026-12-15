import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Пользовательский перенос проекта: владелец указывает почту получателя и подтверждает
 * действие. Проверяется живой маршрут: права, отказы и смена владельца без переноса
 * аккаунтных данных.
 */
const root = await mkdtemp(path.join(tmpdir(), "project-transfer-route-"));
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
process.env.WEBNESTDEV_SITES_DIR = path.join(root, "sites");
process.env.WEBNESTDEV_SANDBOX_DIR = path.join(root, "sandboxes");
delete process.env.DATABASE_URL;

const Fastify = (await import("fastify")).default;
const cookie = (await import("@fastify/cookie")).default;
const { registerProjectRoutes } = await import("./projects.js");
const { createUser, createSession } = await import("../auth/auth-store.js");
const { createProject, getProject, listProjects } = await import("../project-store.js");

const app = Fastify();
await app.register(cookie);
await registerProjectRoutes(app);
await app.ready();

test.after(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

let counter = 0;
async function makeUser() {
  counter += 1;
  return createUser("move-" + counter + "@example.test", "user-password-123");
}
async function headersFor(userId: string) {
  return { cookie: "webnestdev_session=" + (await createSession(userId)).id };
}

test("перенос проекта: подтверждение, получатель и смена владельца", async () => {
  const owner = await makeUser();
  const target = await makeUser();
  const ownerHeaders = await headersFor(owner.id);
  const project = await createProject("Магазин", undefined, owner.id);
  const url = "/api/projects/" + project.id + "/transfer";

  const anonymous = await app.inject({ method: "POST", url, payload: { email: target.email, confirm: true } });
  assert.equal(anonymous.statusCode, 401);

  const noConfirm = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: { email: target.email } });
  assert.equal(noConfirm.statusCode, 400);

  const extra = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: { email: target.email, confirm: true, deleteSource: true } });
  assert.equal(extra.statusCode, 400);

  const unknown = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: { email: "nobody@example.test", confirm: true } });
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.json().code, "USER_NOT_FOUND");

  const self = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: { email: owner.email, confirm: true } });
  assert.equal(self.statusCode, 400);
  assert.equal(self.json().code, "SAME_USER");

  const stranger = await makeUser();
  const foreign = await app.inject({ method: "POST", url, headers: await headersFor(stranger.id), payload: { email: target.email, confirm: true } });
  assert.equal(foreign.statusCode, 404);

  const done = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: { email: target.email.toUpperCase(), confirm: true } });
  assert.equal(done.statusCode, 200);
  assert.equal(done.json().transferred, true);
  assert.equal(done.json().to.email, target.email);

  assert.equal((await getProject(project.id))?.userId, target.id);
  assert.equal((await listProjects(owner.id)).length, 0);
  assert.equal((await listProjects(target.id)).length, 1);

  // Второй раз тот же проект недоступен прежнему владельцу.
  const again = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: { email: target.email, confirm: true } });
  assert.equal(again.statusCode, 404);
});

test("перенос не проходит, если у получателя заполнен лимит проектов", async () => {
  const owner = await makeUser();
  const target = await makeUser();
  const ownerHeaders = await headersFor(owner.id);
  const project = await createProject("Лишний", undefined, owner.id);
  // На бесплатном тарифе — три проекта.
  for (const name of ["Первый", "Второй", "Третий"]) await createProject(name, undefined, target.id);

  const response = await app.inject({
    method: "POST",
    url: "/api/projects/" + project.id + "/transfer",
    headers: ownerHeaders,
    payload: { email: target.email, confirm: true },
  });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().code, "TARGET_PROJECT_LIMIT");
  assert.equal((await getProject(project.id))?.userId, owner.id);
});
