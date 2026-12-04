import test from "node:test";
import assert from "node:assert/strict";
import type { WriterResult } from "../../types.js";
import { mergeConflicts, mergeSummary } from "./merge.js";

const result = (title: string, files: string[], changedFiles: string[], ok = true): WriterResult => ({
  title,
  files,
  changedFiles,
  ok,
  summary: "",
  steps: 1,
});

test("непересекающиеся правки готовы к обычной проверке без merge", () => {
  const summary = mergeSummary([
    result("A", ["src/a.ts"], ["src/a.ts"]),
    result("B", ["src/b.ts"], ["src/b.ts"]),
  ]);
  assert.equal(summary.ready, true);
  assert.deepEqual(summary.changedFiles, ["src/a.ts", "src/b.ts"]);
  assert.deepEqual(summary.conflicts, []);
  assert.deepEqual(summary.failed, []);
});

test("общий файл, упавший исполнитель и файл вне области видны как проблема", () => {
  const both = mergeConflicts([
    result("A", ["src/a.ts"], ["src/a.ts"]),
    result("B", ["src/a.ts"], ["src/a.ts"]),
  ]);
  assert.deepEqual(both, [{ file: "src/a.ts", writers: ["A", "B"] }]);
  const summary = mergeSummary([
    result("A", ["src/a.ts"], ["src/a.ts"], false),
    result("B", ["src/b.ts"], ["src/c.ts"]),
  ]);
  assert.equal(summary.ready, false);
  assert.deepEqual(summary.failed, ["A"]);
  assert.deepEqual(summary.outsideScope, [{ file: "src/c.ts", writer: "B" }]);
});
