import test from "node:test";
import assert from "node:assert/strict";
import { unifiedPatch } from "../../changes/diff.js";
import { applyUnifiedPatch } from "./patch-apply.js";

test("патч воспроизводит изменённый файл", () => {
  const before = "one\ntwo\nthree\n";
  const after = "one\nTWO\nthree\n";
  const applied = applyUnifiedPatch(before, unifiedPatch("src/a.ts", before, after).patch, after);
  assert.equal(applied.ok, true);
  if (applied.ok) assert.equal(applied.text, after);
});

test("патч добавляет и удаляет строки", () => {
  const before = "a\nb\nc\nd\n";
  const after = "a\nb\nnew\nc\n";
  const applied = applyUnifiedPatch(before, unifiedPatch("a.txt", before, after).patch, after);
  assert.equal(applied.ok, true);
  if (applied.ok) assert.equal(applied.text, after);
});

test("патч создаёт новый файл", () => {
  const after = "hello\n";
  const applied = applyUnifiedPatch("", unifiedPatch("new.txt", "", after).patch, after);
  assert.equal(applied.ok, true);
  if (applied.ok) assert.equal(applied.text, after);
});

test("изменённый контекст — конфликт, а не перезапись", () => {
  const before = "one\ntwo\nthree\n";
  const after = "one\nTWO\nthree\n";
  const applied = applyUnifiedPatch("one\nchanged\nthree\n", unifiedPatch("a.txt", before, after).patch, after);
  assert.equal(applied.ok, false);
  if (!applied.ok) assert.match(applied.reason, /не совпадает/);
});
