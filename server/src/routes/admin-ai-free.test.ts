import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Бесплатная модель тарифа «Старт» настраивается из внешней админки. Проверяем то, что важно
 * на практике: ключ не возвращается, пустой ключ не стирает сохранённый, `clearKeys` выключает
 * цепочку, а проверка связи берёт сохранённые значения, когда форма их не прислала.
 */
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
const root = await mkdtemp(path.join(tmpdir(), "admin-free-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const MANAGED = [
  "PLATFORM_AI_FREE_BASE_URL",
  "PLATFORM_AI_FREE_MODEL",
  "PLATFORM_AI_FREE_PROVIDER",
  "PLATFORM_AI_FREE_KEY_1",
  "PLATFORM_AI_FREE_KEY_2",
  "PLATFORM_AI_FREE_KEY_3",
] as const;
const previous = new Map(MANAGED.map(name => [name, process.env[name]]));
for (const name of MANAGED) delete process.env[name];

const Fastify = (await import("fastify")).default;
const { registerAdminAiFreeRoutes } = await import("./admin-ai-free.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");
const { listAudit } = await import("../security/audit-journal.js");

const tested: Array<{ provider: string; baseUrl: string; model: string; token?: string }> = [];
const app = Fastify();
await registerAdminAiFreeRoutes(app, {
  testAi: async config => {
    tested.push(config);
    return { ok: true, model: config.model, provider: config.provider, latencyMs: 1 };
  },
});
await app.ready();

const admin = await createAdmin("free-admin@example.test", "correct-horse-battery");
const session = await createAdminSession(admin.id);
const auth = { authorization: "Bearer " + session.token };

test.after(async () => {
  await app.close();
  for (const [name, value] of previous) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(root, { recursive: true, force: true });
  delete process.env.WEBNESTDEV_STORAGE;
  delete process.env.WEBNESTDEV_DATA_DIR;
  delete process.env.WEBNESTDEV_ENCRYPTION_KEY;
});

test("настройка бесплатной модели без входа недоступна", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/ai/free" });
  assert.equal(response.statusCode, 401);
});

test("без настроек статус называет недостающие переменные", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/ai/free", headers: auth });
  assert.equal(response.statusCode, 200);
  const free = response.json().free;
  assert.equal(free.configured, false);
  assert.equal(free.hasKey, false);
  assert.equal(free.keyCount, 0);
  assert.equal(free.provider, "Agnes AI");
  assert.deepEqual(free.missing, [
    "PLATFORM_AI_FREE_BASE_URL",
    "PLATFORM_AI_FREE_MODEL",
    "PLATFORM_AI_FREE_KEY_1",
  ]);
});

test("админка сохраняет адрес, модель и ключ, но не возвращает ключ", async () => {
  const saved = await app.inject({
    method: "POST",
    url: "/api/admin/ai/free",
    headers: auth,
    payload: {
      baseUrl: "https://free.example/v1",
      model: "agnes-3.0-flash",
      provider: "Agnes AI",
      apiKey: "free-secret-value",
    },
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().saved, true);
  const free = saved.json().free;
  assert.equal(free.configured, true);
  assert.equal(free.baseUrl, "https://free.example/v1");
  assert.equal(free.model, "agnes-3.0-flash");
  assert.equal(free.provider, "Agnes AI");
  assert.equal(free.hasKey, true);
  assert.equal(free.keyCount, 1);
  assert.equal(free.keySource, "panel");
  assert.deepEqual(free.sources, { baseUrl: "panel", model: "panel", provider: "panel" });
  assert.deepEqual(free.missing, []);
  assert.ok(!saved.body.includes("free-secret-value"), "ключ не должен вернуться в ответе");
});

test("пустой apiKey оставляет ключ, а clearKeys выключает цепочку", async () => {
  const changed = await app.inject({
    method: "POST",
    url: "/api/admin/ai/free",
    headers: auth,
    payload: { model: "agnes-3.1-flash", apiKey: "" },
  });
  assert.equal(changed.statusCode, 200);
  assert.equal(changed.json().free.model, "agnes-3.1-flash");
  assert.equal(changed.json().free.hasKey, true, "пустой ключ означает «оставить сохранённый»");

  const cleared = await app.inject({
    method: "POST",
    url: "/api/admin/ai/free",
    headers: auth,
    payload: { clearKeys: true },
  });
  assert.equal(cleared.statusCode, 200);
  assert.equal(cleared.json().free.configured, false);
  assert.equal(cleared.json().free.hasKey, false);
  assert.equal(cleared.json().free.keyCount, 0);
  assert.equal(cleared.json().free.keySource, "none");
  assert.deepEqual(cleared.json().free.missing, ["PLATFORM_AI_FREE_KEY_1"]);
});

test("набор из трёх ключей сохраняется целиком", async () => {
  const saved = await app.inject({
    method: "POST",
    url: "/api/admin/ai/free",
    headers: auth,
    payload: { keys: ["key-one", "key-two", "key-three"] },
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().free.keyCount, 3);
  assert.ok(!saved.body.includes("key-two"), "ключи не возвращаются");
});

test("некорректный адрес и одновременный ключ с очисткой отклоняются", async () => {
  const ftp = await app.inject({
    method: "POST",
    url: "/api/admin/ai/free",
    headers: auth,
    payload: { baseUrl: "ftp://free.example" },
  });
  assert.equal(ftp.statusCode, 400);

  const conflict = await app.inject({
    method: "POST",
    url: "/api/admin/ai/free",
    headers: auth,
    payload: { apiKey: "new-secret", clearKeys: true },
  });
  assert.equal(conflict.statusCode, 400);

  const empty = await app.inject({ method: "POST", url: "/api/admin/ai/free", headers: auth, payload: {} });
  assert.equal(empty.statusCode, 400);
});

test("проверка связи берёт сохранённые адрес, модель и ключ", async () => {
  await app.inject({
    method: "POST",
    url: "/api/admin/ai/free",
    headers: auth,
    payload: { baseUrl: "https://free.example/v1", model: "agnes-3.0-flash", apiKey: "saved-key" },
  });
  tested.length = 0;
  const response = await app.inject({ method: "POST", url: "/api/admin/ai/free/test", headers: auth, payload: {} });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().ok, true);
  assert.equal(tested.length, 1);
  assert.equal(tested[0]?.baseUrl, "https://free.example/v1");
  assert.equal(tested[0]?.model, "agnes-3.0-flash");
  assert.equal(tested[0]?.token, "saved-key");
});

test("проверка черновика идёт с ключом из формы", async () => {
  tested.length = 0;
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/ai/free/test",
    headers: auth,
    payload: { baseUrl: "https://draft.example/v1", model: "draft-model", apiKey: "draft-key" },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(tested[0]?.token, "draft-key");
  assert.equal(tested[0]?.model, "draft-model");
});

test("сохранение пишет событие в журнал безопасности", async () => {
  await app.inject({
    method: "POST",
    url: "/api/admin/ai/free",
    headers: auth,
    payload: { model: "agnes-3.0-flash" },
  });
  const entry = (await listAudit({ action: "platform.keys.updated", limit: 1 }))[0];
  assert.equal(entry?.details?.free, true);
  assert.equal(entry?.details?.model, "agnes-3.0-flash");
});
