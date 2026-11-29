import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
const root = await mkdtemp(path.join(tmpdir(), "admin-ai-catalog-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const Fastify = (await import("fastify")).default;
const { registerAdminAiCatalogRoutes } = await import("./admin-ai-catalog.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");
type CatalogIndex = Awaited<ReturnType<typeof import("../provider/upstream-catalog.js").getUpstreamCatalogIndex>>;
type CatalogProvider = import("../provider/upstream-catalog.js").UpstreamCatalogProvider;

const seen: { baseUrl: string; token: string | undefined; refresh: boolean } = {
  baseUrl: "",
  token: undefined,
  refresh: false,
};
let current: CatalogIndex = null;

function provider(overrides: Partial<CatalogProvider> = {}): CatalogProvider {
  return {
    name: "acme/fp8",
    promptPerMillion: 10,
    completionPerMillion: 100,
    cacheReadPerMillion: null,
    currency: "RUB",
    contextLength: 128_000,
    maxCompletionTokens: 8_000,
    supportedParameters: ["tools"],
    tools: true,
    ambiguous: false,
    duplicateCount: 1,
    isUnofficial: false,
    isModerated: false,
    storesDataInRussia: true,
    isFz152Compliant: true,
    hostedOnPolza: true,
    ...overrides,
  };
}

const app = Fastify();
await registerAdminAiCatalogRoutes(app, {
  saved: () => null,
  index: async (baseUrl, token, options) => {
    seen.baseUrl = baseUrl;
    seen.token = token;
    seen.refresh = options?.refresh === true;
    return current;
  },
});
await app.ready();

const admin = await createAdmin("catalog-admin@example.test", "correct-horse-battery");
const session = await createAdminSession(admin.id);
const auth = { authorization: "Bearer " + session.token };

test.after(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
  delete process.env.WEBNESTDEV_STORAGE;
  delete process.env.WEBNESTDEV_DATA_DIR;
  delete process.env.WEBNESTDEV_ENCRYPTION_KEY;
});

test("каталог закрыт без входа администратора", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/ai/catalog" });
  assert.equal(response.statusCode, 401);
});

test("без Base URL — 400 и понятный текст", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/ai/catalog", headers: auth });
  assert.equal(response.statusCode, 400);
  assert.match((response.json() as { error: string }).error, /Base URL/);
});

test("каталог сводится к списку моделей: цены, инструменты, валюта", async () => {
  current = {
    fetchedAt: "2026-11-29T09:00:00.000Z",
    stale: false,
    models: new Map([
      ["deepseek/flash", {
        id: "deepseek/flash",
        name: "DeepSeek Flash",
        contextLength: 128_000,
        topProvider: "acme/top",
        fetchedAt: "2026-11-29T09:00:00.000Z",
        providers: [
          provider(),
          provider({ name: "acme/top", promptPerMillion: 30, completionPerMillion: 120, tools: false }),
        ],
      }],
      ["plain/model", {
        id: "plain/model",
        name: "Plain",
        contextLength: null,
        topProvider: null,
        fetchedAt: "2026-11-29T09:00:00.000Z",
        providers: [],
      }],
    ]),
  } as CatalogIndex;

  const response = await app.inject({
    method: "GET",
    url: "/api/admin/ai/catalog?baseUrl=https%3A%2F%2Fgateway.example%2Fv1&refresh=1",
    headers: { ...auth, "x-ai-provider-key": "sk-draft" },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json() as {
    baseUrl: string;
    fetchedAt: string;
    stale: boolean;
    currency: string | null;
    count: number;
    models: Array<{
      id: string;
      providerCount: number;
      tools: boolean;
      price: { prompt: number | null; completion: number | null; currency: string | null } | null;
      topPrice: { prompt: number | null; completion: number | null; currency: string | null } | null;
      contextLength: number | null;
    }>;
  };
  assert.equal(body.baseUrl, "https://gateway.example/v1");
  assert.equal(body.count, 2);
  assert.equal(body.currency, "RUB");
  assert.equal(body.stale, false);
  const flash = body.models.find(model => model.id === "deepseek/flash");
  assert.ok(flash);
  assert.equal(flash.providerCount, 2);
  assert.equal(flash.tools, true);
  assert.deepEqual(flash.price, { prompt: 10, completion: 100, currency: "RUB" });
  assert.deepEqual(flash.topPrice, { prompt: 30, completion: 120, currency: "RUB" });
  const plain = body.models.find(model => model.id === "plain/model");
  assert.deepEqual(plain?.price, null);
  assert.deepEqual(plain?.topPrice, null);
  // Ключ черновика идёт заголовком, а не в query, и попадает в каталог как token.
  assert.equal(seen.token, "sk-draft");
  assert.equal(seen.refresh, true);
});

test("шлюз не отдал каталог — 502 с адресом", async () => {
  current = null;
  const response = await app.inject({
    method: "GET",
    url: "/api/admin/ai/catalog?baseUrl=https%3A%2F%2Fgateway.example%2Fv1",
    headers: auth,
  });
  assert.equal(response.statusCode, 502);
  const body = response.json() as { error: string; baseUrl: string };
  assert.match(body.error, /Каталог моделей недоступен/);
  assert.equal(body.baseUrl, "https://gateway.example/v1");
});
