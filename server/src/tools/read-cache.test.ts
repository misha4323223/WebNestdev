import test from "node:test";
import assert from "node:assert/strict";
import { forgetReadPaths, invalidateReadCache, readCacheGet, readCacheKey, readCacheSize, rememberRead, resetReadCache } from "./read-cache.js";

function entry(preview: string) {
  return { hash: "h", preview, totalChars: 1000, fullChars: 5000, truncated: false };
}

test("кэш привязан к запуску, файлу и окну чтения", () => {
  resetReadCache();
  const first = readCacheKey("p", "run-1", "./src/App.tsx", "lines:1:120");
  const same = readCacheKey("p", "run-1", "src/App.tsx", "lines:1:120");
  const otherRun = readCacheKey("p", "run-2", "src/App.tsx", "lines:1:120");
  const otherWindow = readCacheKey("p", "run-1", "src/App.tsx", "lines:121:120");
  assert.equal(first, same, "«./» и «\\» не создают второй ключ");
  assert.notEqual(first, otherRun);
  assert.notEqual(first, otherWindow);
  rememberRead(first, entry("a"));
  assert.equal(readCacheGet(first)?.preview, "a");
  assert.equal(readCacheGet(otherRun), undefined);
});

test("обрезка сбрасывает все окна перечисленных файлов, не трогая остальные", () => {
  resetReadCache();
  const lines = readCacheKey("p", "run-1", "src/App.tsx", "lines:1:120");
  const chars = readCacheKey("p", "run-1", "src/App.tsx", "chars:0:20000");
  const other = readCacheKey("p", "run-1", "src/main.ts", "lines:1:120");
  const otherRun = readCacheKey("p", "run-2", "src/App.tsx", "lines:1:120");
  for (const key of [lines, chars, other, otherRun]) rememberRead(key, entry("x"));
  forgetReadPaths("p", "run-1", ["./src/App.tsx"]);
  assert.equal(readCacheGet(lines), undefined, "все окна файла забыты");
  assert.equal(readCacheGet(chars), undefined);
  assert.equal(readCacheGet(other)?.preview, "x", "другой файл не тронут");
  assert.equal(readCacheGet(otherRun)?.preview, "x", "другой запуск не тронут");
});

test("правка файла сбрасывает только его окна в этом запуске", () => {
  resetReadCache();
  const target = readCacheKey("p", "run-1", "src/App.tsx", "lines:1:120");
  const sibling = readCacheKey("p", "run-1", "src/App.css", "lines:1:120");
  rememberRead(target, entry("x"));
  rememberRead(sibling, entry("y"));
  invalidateReadCache("p", "run-1", "src/App.tsx");
  assert.equal(readCacheGet(target), undefined);
  assert.equal(readCacheGet(sibling)?.preview, "y");
  assert.equal(readCacheSize(), 1);
});
