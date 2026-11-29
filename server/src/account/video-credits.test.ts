import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "video-credits-"));
delete process.env.PLATFORM_VIDEO_CREDITS_PER_SECOND;

const {
  DEFAULT_VIDEO_CREDITS_PER_SECOND,
  chargeVideoCredits,
  videoCreditCheck,
  videoCreditsFor,
  videoCreditsPerSecond,
} = await import("./video-credits.js");
const { getCreditBudget } = await import("./usage-store.js");

test("ставка по умолчанию — безубыток Seedance 2 Mini (13 кредитов за секунду)", () => {
  assert.equal(DEFAULT_VIDEO_CREDITS_PER_SECOND, 13);
  assert.equal(videoCreditsPerSecond(), 13);
  // 5 секунд × 13 = 65 кредитов ≈ 12,9 ₽ — ровно себестоимость ролика.
  assert.equal(videoCreditsFor("pro", 5), 65);
  assert.equal(videoCreditsFor("team", 10), 130);
});

test("на бесплатном тарифе видео кредиты не тратит", async () => {
  assert.equal(videoCreditsFor("free", 5), 0);
  assert.deepEqual(await videoCreditCheck("free-user", "free", 5), { credits: 0, remaining: 0 });
  assert.equal(await chargeVideoCredits({ userId: "free-user", plan: "free", projectId: "p", durationSeconds: 5 }), 0);
});

test("ставка из панели меняет цену ролика, некорректная — возвращает значение по умолчанию", () => {
  process.env.PLATFORM_VIDEO_CREDITS_PER_SECOND = "16";
  assert.equal(videoCreditsPerSecond(), 16);
  assert.equal(videoCreditsFor("pro", 5), 80);
  process.env.PLATFORM_VIDEO_CREDITS_PER_SECOND = "0";
  assert.equal(videoCreditsPerSecond(), DEFAULT_VIDEO_CREDITS_PER_SECOND);
  process.env.PLATFORM_VIDEO_CREDITS_PER_SECOND = "abc";
  assert.equal(videoCreditsPerSecond(), DEFAULT_VIDEO_CREDITS_PER_SECOND);
  delete process.env.PLATFORM_VIDEO_CREDITS_PER_SECOND;
});

test("списание за ролик попадает в тот же бюджет, что и запуски агента", async () => {
  const userId = "video-credits-" + randomUUID();
  const before = await getCreditBudget(userId, "pro");
  const charged = await chargeVideoCredits({ userId, plan: "pro", projectId: "project-1", durationSeconds: 5 });
  assert.equal(charged, 65);
  const after = await getCreditBudget(userId, "pro");
  assert.equal(after.used - before.used, 65);
  assert.equal((await videoCreditCheck(userId, "pro", 5)).remaining, before.remaining - 65);
});
