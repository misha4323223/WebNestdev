import test from "node:test";
import assert from "node:assert/strict";
import { createWorkingMemory, workingStateText } from "./working-memory.js";
import { describeRead, failureReasonOf, journalToolError, journalToolResult, signaturesOf } from "./tool-journal.js";

function memory() {
  return createWorkingMemory("починить кнопку", undefined, undefined);
}

test("чтение оставляет путь, диапазон и сигнатуры, а не весь текст", () => {
  const output = {
    path: "./src/App.tsx",
    content: "export function App() {}\nclass Header {}\nconst useMenu = () => 1;\nexport interface Props {}\n",
    totalLines: 480,
    lineStart: 1,
    lineEnd: 120,
  };
  const read = describeRead(output);
  assert.deepEqual(read, {
    path: "./src/App.tsx",
    range: "строки 1–120 из 480",
    hint: "App, Header, useMenu, Props",
  });
  assert.equal(signaturesOf("def main():\nclass Repo:\n"), "main, Repo");
  assert.equal(describeRead({ path: "a.png", binary: true, bytes: 2048 })?.range, "двоичный файл");
  assert.equal(describeRead(null), null);
});

test("неудача записывается с причиной и не дублируется", () => {
  const working = memory();
  journalToolResult(working, "terminal.exec", { command: "npm run build" }, { ok: false, exitCode: 1, stderr: "error TS2307: Cannot find module './App'\n" });
  journalToolResult(working, "terminal.exec", { command: "npm run build" }, { ok: false, exitCode: 1, stderr: "error TS2307: Cannot find module './App'\n" });
  assert.equal(working.failures.length, 1);
  assert.equal(working.failures[0].action, "terminal.exec npm run build");
  assert.match(working.failures[0].reason, /TS2307/);
  assert.equal(working.moment, "terminal.exec npm run build");
  assert.equal(failureReasonOf({ error: "нет доступа" }), "нет доступа");
});

test("исключение инструмента тоже попадает в журнал", () => {
  const working = memory();
  journalToolError(working, "fs.edit", { path: "src/App.tsx" }, "oldText не найден в файле");
  assert.deepEqual(working.failures[0], { action: "fs.edit src/App.tsx", reason: "oldText не найден в файле" });
});

test("повторное чтение заменяет запись, а старые вытесняются", () => {
  const working = memory();
  for (let index = 0; index < 12; index++) {
    journalToolResult(working, "fs.read", { path: "src/file" + index + ".ts" }, { path: "src/file" + index + ".ts", content: "export const x = 1;", totalLines: 1, lineStart: 1, lineEnd: 1 });
  }
  assert.equal(working.reads.length, 8, "список ограничен");
  assert.equal(working.reads[0].path, "src/file11.ts", "свежее сверху");
  journalToolResult(working, "fs.read", { path: "src/file10.ts" }, { path: "src/file10.ts", content: "export const y = 2;", totalLines: 30, lineStart: 1, lineEnd: 30 });
  assert.equal(working.reads.filter(item => item.path === "src/file10.ts").length, 1);
  assert.equal(working.reads[0].path, "src/file10.ts");
});

test("вызов без аргументов не ломает журнал", () => {
  const working = memory();
  journalToolResult(working, "fs.read", undefined, { path: "src/a.ts", content: "export const a = 1;" });
  journalToolError(working, "terminal.exec", undefined, "нет доступа");
  assert.equal(working.reads[0].path, "src/a.ts");
  assert.equal(working.failures[0].action, "terminal.exec");
});

test("блок состояния показывает журнал и держит общий предел", () => {
  const working = memory();
  journalToolResult(working, "fs.read", { path: "src/App.tsx" }, { path: "src/App.tsx", content: "export function App() {}\n", totalLines: 10, lineStart: 1, lineEnd: 10 });
  journalToolResult(working, "terminal.exec", { command: "npm test" }, { ok: false, exitCode: 1, stderr: "1 failing\n" });
  const text = workingStateText(working);
  assert.match(text, /Прочитано \(факты не перечитывай без причины\):/);
  assert.match(text, /src\/App\.tsx — строки 1–10 из 10: App/);
  assert.match(text, /Не получилось \(не повторяй то же самое\):/);
  assert.match(text, /Последнее действие: terminal\.exec npm test/);
  assert.ok(text.length <= 10_000, "блок не растёт бесконечно");
});
