import test from "node:test";
import assert from "node:assert/strict";
import { PREVIEW_MEMORY_PREMIUM_MB, previewMemoryMb } from "./preview-memory.js";

test("Премиум получает 2 ГБ памяти для контейнера предпросмотра", () => {
  assert.equal(PREVIEW_MEMORY_PREMIUM_MB, 2048);
  assert.equal(previewMemoryMb(512, "team"), 2048);
  assert.equal(previewMemoryMb(1024, "team"), 2048);
});

test("другие тарифы сохраняют базовый лимит, а больший лимит не уменьшается", () => {
  assert.equal(previewMemoryMb(512, "free"), 512);
  assert.equal(previewMemoryMb(1024, "pro"), 1024);
  assert.equal(previewMemoryMb(4096, "team"), 4096);
});
