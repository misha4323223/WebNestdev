import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
const root = await mkdtemp(path.join(tmpdir(), "admin-ai-chain-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const Fastify = (await import("fastify")).default;
const { registerAdminAiChainRoutes } = await import("./admin-ai-chain.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");
const { MODEL_CHAIN_ENV, readModelChain } = await import("../provider/model-chain.js");
type ModelChainEntry = import("../provider/model-chain.js").ModelChainEntry;

function entry(id: string, enabled = true): ModelChainEntry {
  return {
    id,
    name: id === "nestdev" ? "NestDev" : id.toUpperCase(),
    config: { provider: "test", baseUrl: "https://gateway.example/v1", model: id },
    builtin: id === "nestdev",
    enabled,
    plans: ["pro", "team"],
  };
}

const candidates = [entry("nestdev"), entry("max"), entry("mini"), entry("off", false)];

const app = Fastify();
await registerAdminAiChainRoutes(app, { candidates: async () => candidates });
await app.ready();

const admin = await createAdmin("chain-admin@example.test", "correct-horse-battery");
const session = await createAdminSession(admin.id);
const auth = { authorization: "Bearer " + session.token };

test.after(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
  delete process.env.WEBNESTDEV_STORAGE;
  delete process.env.WEBNESTDEV_DATA_DIR;
  delete process.env.WEBNESTDEV_ENCRYPTION_KEY;
  delete process.env[MODEL_CHAIN_ENV];
});

test("цепочка закрыта без входа администратора", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/ai/chain" });
  assert.equal(response.statusCode, 401);
});

test("по умолчанию цепочка пустая, список моделей отдан", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/ai/chain", headers: auth });
  assert.equal(response.statusCode, 200);
  const body = response.json() as {
    chain: {
      ids: string[];
      max: number;
      missing: string[];
      problem: string | null;
      available: Array<{ id: string; enabled: boolean }>;
    };
  };
  assert.deepEqual(body.chain.ids, []);
  assert.equal(body.chain.max, 8);
  assert.deepEqual(body.chain.missing, []);
  assert.equal(body.chain.problem, null);
  assert.equal(body.chain.available.length, 4);
});

test("порядок сохраняется и читается обратно из хранилища платформы", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/ai/chain",
    headers: auth,
    payload: { ids: ["max", "mini"] },
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual((response.json() as { chain: { ids: string[] } }).chain.ids, ["max", "mini"]);
  assert.deepEqual(readModelChain(), { ids: ["max", "mini"], problem: null });

  const read = await app.inject({ method: "GET", url: "/api/admin/ai/chain", headers: auth });
  assert.deepEqual((read.json() as { chain: { ids: string[] } }).chain.ids, ["max", "mini"]);
});

test("чужая модель, повтор, выключенная модель и больше восьми отклоняются", async () => {
  const cases: Array<{ ids: string[]; pattern: RegExp }> = [
    { ids: ["ghost"], pattern: /не найдена в каталоге/ },
    { ids: ["max", "max"], pattern: /дважды/ },
    { ids: ["off"], pattern: /выключена/ },
    { ids: Array.from({ length: 9 }, (_, index) => "m" + index), pattern: /не больше 8/ },
  ];
  for (const item of cases) {
    const response = await app.inject({
      method: "POST",
      url: "/api/admin/ai/chain",
      headers: auth,
      payload: { ids: item.ids },
    });
    assert.equal(response.statusCode, 400);
    assert.match((response.json() as { error: string }).error, item.pattern);
  }
  // Отклонённый запрос ничего не меняет.
  assert.deepEqual(readModelChain().ids, ["max", "mini"]);
});

test("пустой массив выключает обход и не возвращает значение окружения", async () => {
  process.env[MODEL_CHAIN_ENV] = '["mini"]';
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/ai/chain",
    headers: auth,
    payload: { ids: [] },
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual((response.json() as { chain: { ids: string[] } }).chain.ids, []);
  // В хранилище записан `[]`, поэтому выключение важнее переменной окружения.
  assert.deepEqual(readModelChain(), { ids: [], problem: null });
});
