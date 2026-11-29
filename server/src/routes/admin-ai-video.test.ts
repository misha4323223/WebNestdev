import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Генерация видео настраивается из внешней админки: адрес, модель, провайдер и токен.
 * Проверяем то, что важно на практике: ключ не возвращается, пустой ключ не стирает сохранённый,
 * а `clearKeys` действительно выключает генерацию.
 */
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
const root = await mkdtemp(path.join(tmpdir(), "admin-video-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const MANAGED = [
  "PLATFORM_VIDEO_BASE_URL",
  "PLATFORM_VIDEO_MODEL",
  "PLATFORM_VIDEO_PROVIDER",
  "PLATFORM_VIDEO_KEY_1",
  "PLATFORM_VIDEO_KEY_2",
  "PLATFORM_VIDEO_KEY_3",
  "PLATFORM_VIDEO_CREDITS_PER_SECOND",
] as const;
const previous = new Map(MANAGED.map(name => [name, process.env[name]]));
for (const name of MANAGED) delete process.env[name];

const Fastify = (await import("fastify")).default;
const { registerAdminAiVideoRoutes } = await import("./admin-ai-video.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");

const app = Fastify();
// Каталог подменён: тест не должен ходить в сеть за списком моделей.
const catalogCalls: Array<{ baseUrl: string; apiKey: string }> = [];
await registerAdminAiVideoRoutes(app, {
  listVideoModels: async ({ baseUrl, apiKey }) => {
    catalogCalls.push({ baseUrl, apiKey: apiKey ?? "" });
    return {
      models: [
        { id: "bytedance/seedance-2-mini", name: "Seedance 2 Mini", pricePerSecond: 2.56, recommendedCreditsPerSecond: 13, source: "catalog" },
      ],
      warning: null,
      source: "catalog",
    };
  },
});
await app.ready();

const admin = await createAdmin("video-admin@example.test", "correct-horse-battery");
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

test("настройка видео без входа недоступна", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/ai/video" });
  assert.equal(response.statusCode, 401);
});

test("без настроек статус честно называет недостающие переменные", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/ai/video", headers: auth });
  assert.equal(response.statusCode, 200);
  const video = response.json().video;
  assert.equal(video.configured, false);
  assert.equal(video.hasKey, false);
  assert.equal(video.keyCount, 0);
  assert.deepEqual(video.missing, ["PLATFORM_VIDEO_BASE_URL", "PLATFORM_VIDEO_MODEL", "PLATFORM_VIDEO_KEY_1"]);
});

test("админка сохраняет Base URL, модель и токен, но не возвращает токен", async () => {
  const saved = await app.inject({
    method: "POST",
    url: "/api/admin/ai/video",
    headers: auth,
    payload: {
      baseUrl: "https://video.example/v1",
      model: "video-model-1",
      provider: "Video Gateway",
      apiKey: "video-secret-value",
    },
  });
  assert.equal(saved.statusCode, 200);
  const video = saved.json().video;
  assert.equal(saved.json().saved, true);
  assert.equal(video.configured, true);
  assert.equal(video.baseUrl, "https://video.example/v1");
  assert.equal(video.model, "video-model-1");
  assert.equal(video.provider, "Video Gateway");
  assert.equal(video.apiStyle, "openai");
  assert.equal(video.hasKey, true);
  assert.equal(video.keyCount, 1);
  assert.equal(video.keySource, "panel");
  assert.ok(!saved.body.includes("video-secret-value"), "токен не должен вернуться в ответе");
});

test("пустой apiKey сохраняет текущий токен, а clearKeys выключает генерацию", async () => {
  const changed = await app.inject({
    method: "POST",
    url: "/api/admin/ai/video",
    headers: auth,
    payload: { model: "video-model-2", apiKey: "" },
  });
  assert.equal(changed.statusCode, 200);
  assert.equal(changed.json().video.model, "video-model-2");
  assert.equal(changed.json().video.hasKey, true, "пустой ключ означает «оставить сохранённый»");

  const cleared = await app.inject({
    method: "POST",
    url: "/api/admin/ai/video",
    headers: auth,
    payload: { clearKeys: true },
  });
  assert.equal(cleared.statusCode, 200);
  assert.equal(cleared.json().video.configured, false);
  assert.equal(cleared.json().video.hasKey, false);
  assert.deepEqual(cleared.json().video.missing, ["PLATFORM_VIDEO_KEY_1"]);
});

test("ставка кредитов за секунду сохраняется и меняет цену ролика", async () => {
  const saved = await app.inject({
    method: "POST",
    url: "/api/admin/ai/video",
    headers: auth,
    payload: { creditsPerSecond: 51 },
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().video.creditsPerSecond, 51, "дорогая модель требует более высокой ставки");

  const reset = await app.inject({
    method: "POST",
    url: "/api/admin/ai/video",
    headers: auth,
    payload: { creditsPerSecond: 0 },
  });
  assert.equal(reset.statusCode, 200);
  assert.equal(reset.json().video.creditsPerSecond, 13, "0 возвращает безубыток модели по умолчанию");

  const negative = await app.inject({
    method: "POST",
    url: "/api/admin/ai/video",
    headers: auth,
    payload: { creditsPerSecond: -5 },
  });
  assert.equal(negative.statusCode, 400);
});

test("список моделей берёт сохранённые адрес и ключ", async () => {
  const unauthorized = await app.inject({ method: "POST", url: "/api/admin/ai/video/models", payload: {} });
  assert.equal(unauthorized.statusCode, 401, "каталог доступен только администратору");

  // Ключи предыдущим тестом очищены — без сохранённого ключа адреса нет, и это честный 400.
  const nothingSaved = await app.inject({
    method: "POST",
    url: "/api/admin/ai/video/models",
    headers: auth,
    payload: {},
  });
  assert.equal(nothingSaved.statusCode, 400);

  await app.inject({
    method: "POST",
    url: "/api/admin/ai/video",
    headers: auth,
    payload: { baseUrl: "https://video.example/v1", apiKey: "video-secret-value" },
  });

  const response = await app.inject({
    method: "POST",
    url: "/api/admin/ai/video/models",
    headers: auth,
    payload: {},
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.baseUrl, "https://video.example/v1", "адрес берётся из сохранённых настроек");
  assert.equal(catalogCalls.at(-1)?.apiKey, "video-secret-value", "ключ — сохранённый, но в ответ не попадает");
  assert.deepEqual(body.models.map((item: { id: string }) => item.id), ["bytedance/seedance-2-mini"]);
  assert.ok(!response.body.includes("video-secret-value"), "токен не должен вернуться в ответе");

  const draft = await app.inject({
    method: "POST",
    url: "/api/admin/ai/video/models",
    headers: auth,
    payload: { baseUrl: "https://polza.ai/api/v1", apiKey: "new-key" },
  });
  assert.equal(draft.statusCode, 200);
  assert.equal(catalogCalls.at(-1)?.baseUrl, "https://polza.ai/api/v1", "черновик формы можно проверить до сохранения");
  assert.equal(catalogCalls.at(-1)?.apiKey, "new-key");
});

test("выбор известной модели сам поднимает ставку до безубытка", async () => {
  const saved = await app.inject({
    method: "POST",
    url: "/api/admin/ai/video",
    headers: auth,
    payload: { model: "bytedance/seedance-2" },
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().video.creditsPerSecond, 65, "12,82 ₽/с требует 65 кредитов за секунду");

  const higher = await app.inject({
    method: "POST",
    url: "/api/admin/ai/video",
    headers: auth,
    payload: { creditsPerSecond: 90, model: "bytedance/seedance-2-mini" },
  });
  assert.equal(higher.json().video.creditsPerSecond, 90, "выставленную вручную ставку выше безубытка не понижаем");

  await app.inject({ method: "POST", url: "/api/admin/ai/video", headers: auth, payload: { creditsPerSecond: 13 } });
});

test("некорректный адрес и одновременный ключ с очисткой отклоняются", async () => {
  const ftp = await app.inject({
    method: "POST",
    url: "/api/admin/ai/video",
    headers: auth,
    payload: { baseUrl: "ftp://video.example" },
  });
  assert.equal(ftp.statusCode, 400);

  const conflict = await app.inject({
    method: "POST",
    url: "/api/admin/ai/video",
    headers: auth,
    payload: { apiKey: "new-secret", clearKeys: true },
  });
  assert.equal(conflict.statusCode, 400);
});
