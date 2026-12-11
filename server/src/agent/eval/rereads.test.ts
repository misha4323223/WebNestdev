import test from "node:test";
import assert from "node:assert/strict";
import { readPathOf, summarizeReads } from "./rereads.js";

test("путь берётся только у читающих инструментов", () => {
  assert.equal(readPathOf("fs.read", { path: "./src/app.ts" }), "src/app.ts");
  assert.equal(readPathOf("fs.grep", { path: "src" }), "src");
  assert.equal(readPathOf("fs.write", { path: "src/app.ts" }), null, "запись — не чтение");
  assert.equal(readPathOf("fs.read", {}), null);
  assert.equal(readPathOf("fs.read", null), null);
});

test("повтор того же файла считается, другой файл и другой инструмент — нет", () => {
  const summary = summarizeReads([
    { tool: "fs.read", path: "a.ts", step: 1 },
    { tool: "fs.read", path: "b.ts", step: 2 },
    { tool: "fs.read", path: "a.ts", step: 3 },
    { tool: "fs.grep", path: "a.ts", step: 4 },
  ], null);
  assert.deepEqual(summary, { reads: 4, rereads: 1, rereadsAfterCut: 0 });
});

test("чтения после первого среза отделены от повторов до него", () => {
  const summary = summarizeReads([
    { tool: "fs.read", path: "a.ts", step: 2 },
    { tool: "fs.read", path: "a.ts", step: 5 },
    { tool: "fs.read", path: "a.ts", step: 9 },
    { tool: "fs.read", path: "a.ts", step: 12 },
  ], 9);
  assert.equal(summary.rereads, 3);
  assert.equal(summary.rereadsAfterCut, 2, "срез на шаге 9: шаги 9 и 12 уже после среза");
});

test("без среза и без чтений метрика честно нулевая", () => {
  assert.deepEqual(summarizeReads([], null), { reads: 0, rereads: 0, rereadsAfterCut: 0 });
  assert.deepEqual(summarizeReads([], 4), { reads: 0, rereads: 0, rereadsAfterCut: 0 });
});
