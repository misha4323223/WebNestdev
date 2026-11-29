import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// Свой каталог данных: JSON-режим пишет расход в дневные файлы, общие для всех тестов.
process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "image-credits-"));

const { IMAGE_CREDITS, chargeImageCredits, imageCreditCheck, imageCreditsFor } = await import("./image-credits.js");
const { getCreditBudget } = await import("./usage-store.js");

test("на бесплатном тарифе кредитов нет: картинки считаются дневным лимитом", async () => {
  assert.equal(imageCreditsFor("free"), 0);
  assert.deepEqual(await imageCreditCheck("free-user", "free"), { credits: 0, remaining: 0 });
  assert.equal(
    await chargeImageCredits({ userId: "free-user", plan: "free", projectId: "project-1", model: "flux" }),
    0,
    "списывать нечего — на бесплатном тарифе кредитного пула нет",
  );
});

test("платный тариф платит 10 кредитов за изображение — независимо от модели", () => {
  assert.equal(IMAGE_CREDITS, 10);
  assert.equal(imageCreditsFor("pro"), 10);
  assert.equal(imageCreditsFor("team"), 10);
});

test("списание за изображение попадает в тот же бюджет, что и запуски агента", async () => {
  const userId = "image-credits-" + randomUUID();
  const before = await getCreditBudget(userId, "pro");
  const charged = await chargeImageCredits({ userId, plan: "pro", projectId: "project-1", model: "@cf/black-forest-labs/flux-1-schnell" });
  assert.equal(charged, 10);
  const after = await getCreditBudget(userId, "pro");
  assert.equal(after.used - before.used, 10);
  // Проверка бюджета видит ту же цифру: картинка уменьшает остаток на 10 кредитов.
  assert.equal((await imageCreditCheck(userId, "pro")).remaining, before.remaining - 10);
});
