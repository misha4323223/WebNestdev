import test from "node:test";
import assert from "node:assert/strict";
import {
  RUB_PER_CREDIT,
  creditsForKnownVideoModel,
  fetchVideoModelCatalog,
  looksLikeVideoModel,
  parseVideoModelCatalog,
  recommendedCreditsPerSecond,
  videoModelsUrl,
} from "./video-model-catalog.js";

/** Каталог Polza: тип модели и цена за секунду лежат в разных полях. */
const catalogPayload = {
  data: [
    {
      id: "bytedance/seedance-2-mini",
      name: "Seedance 2 Mini",
      type: "video",
      pricing: { per_second: 2.56 },
    },
    {
      id: "kling/v3",
      name: "Kling 3.0",
      modality: "text-to-video",
      price_per_second: "10",
    },
    {
      id: "openai/gpt-5",
      name: "GPT-5",
      type: "chat",
      pricing: { prompt: 0.5, completion: 1.5 },
    },
    {
      id: "google/nano-banana-2",
      name: "Nano Banana 2",
      output: ["image"],
    },
  ],
};

test("в список попадают только видео-модели, дешёвые сверху", () => {
  const models = parseVideoModelCatalog(catalogPayload);
  assert.deepEqual(models.map(item => item.id), ["bytedance/seedance-2-mini", "kling/v3"]);
  assert.equal(models[0].pricePerSecond, 2.56);
  assert.equal(models[1].pricePerSecond, 10, "цена строкой тоже разбирается");
  assert.equal(models[0].source, "catalog");
});

test("рекомендованная ставка покрывает себестоимость", () => {
  // 2,56 ₽ / 0,198 ₽ = 12,9 → 13 кредитов за секунду.
  assert.equal(recommendedCreditsPerSecond(2.56), 13);
  assert.equal(recommendedCreditsPerSecond(10), 51);
  assert.equal(RUB_PER_CREDIT, 0.198);
  const models = parseVideoModelCatalog(catalogPayload);
  assert.equal(models[0].recommendedCreditsPerSecond, 13);
  assert.equal(models[1].recommendedCreditsPerSecond, 51);
});

test("модель без цены остаётся в списке, но без ставки", () => {
  const models = parseVideoModelCatalog({ data: [{ id: "sora-video", type: "video" }] });
  assert.equal(models.length, 1);
  assert.equal(models[0].pricePerSecond, null);
  assert.equal(models[0].recommendedCreditsPerSecond, null);
});

test("видео узнаётся по модальности и по идентификатору", () => {
  assert.equal(looksLikeVideoModel("x", { modality: "text-to-video" }), true);
  assert.equal(looksLikeVideoModel("veo3", null), true);
  assert.equal(looksLikeVideoModel("bytedance/seedance-2", null), true);
  assert.equal(looksLikeVideoModel("gpt-5", { type: "chat" }), false);
  assert.equal(looksLikeVideoModel("nano-banana-2", { output: ["image"] }), false);
});

test("у Polza каталог просят с типом video, у остальных — просто /models", () => {
  assert.equal(videoModelsUrl("https://polza.ai/api/v1"), "https://polza.ai/api/v1/models?type=video");
  assert.equal(videoModelsUrl("https://video.example/v1/"), "https://video.example/v1/models");
});

test("известные модели дают безубыточную ставку, неизвестные — нет", () => {
  assert.equal(creditsForKnownVideoModel("bytedance/seedance-2-mini"), 13);
  assert.equal(creditsForKnownVideoModel("Kling/V3"), 51);
  assert.equal(creditsForKnownVideoModel("bytedance/seedance-2"), 65);
  assert.equal(creditsForKnownVideoModel("some-other-model"), null);
});

test("каталог дополнил список известными моделями и не потерял цены", async () => {
  const catalog = await fetchVideoModelCatalog({
    baseUrl: "https://polza.ai/api/v1",
    apiKey: "secret-key",
    fetchImpl: (async () => new Response(JSON.stringify(catalogPayload), { status: 200 })) as typeof fetch,
  });
  assert.equal(catalog.warning, null);
  assert.equal(catalog.source, "mixed");
  const ids = catalog.models.map(item => item.id);
  assert.ok(ids.includes("kling/v3"));
  assert.ok(ids.includes("grok-imagine-video-1-5"), "модель из известного списка тоже в выборе");
  const seedance = catalog.models.find(item => item.id === "bytedance/seedance-2-mini");
  assert.equal(seedance?.pricePerSecond, 2.56);
});

test("сбой каталога не оставляет пустую форму", async () => {
  const failed = await fetchVideoModelCatalog({
    baseUrl: "https://polza.ai/api/v1",
    fetchImpl: (async () => new Response("oops", { status: 502 })) as typeof fetch,
  });
  assert.equal(failed.source, "known");
  assert.match(failed.warning ?? "", /HTTP 502/);
  assert.ok(failed.models.length >= 5, "известные модели остаются");

  const broken = await fetchVideoModelCatalog({
    baseUrl: "https://polza.ai/api/v1",
    fetchImpl: (async () => { throw new Error("network down"); }) as typeof fetch,
  });
  assert.equal(broken.source, "known");
  assert.ok(broken.warning);
});

test("локальный адрес каталога отклоняется без запроса", async () => {
  let called = false;
  const result = await fetchVideoModelCatalog({
    baseUrl: "https://localhost/v1",
    fetchImpl: (async () => { called = true; return new Response("{}"); }) as typeof fetch,
  });
  assert.equal(called, false);
  assert.match(result.warning ?? "", /приватные|https/i);
});

test("каталог без видео-моделей честно об этом говорит", async () => {
  const result = await fetchVideoModelCatalog({
    baseUrl: "https://video.example/v1",
    fetchImpl: (async () => new Response(JSON.stringify({ data: [{ id: "gpt-5", type: "chat" }] }))) as typeof fetch,
  });
  assert.match(result.warning ?? "", /не нашлось видео-моделей/);
  assert.ok(result.models.every(item => item.source === "known"));
});
