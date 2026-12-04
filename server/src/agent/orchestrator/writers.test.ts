import test from "node:test";
import assert from "node:assert/strict";
import { allowedWriterCall, normalizeWriterPath, normalizeWriterRequest } from "./writers.js";

test("путь исполнителя всегда относительный и без выхода из проекта", () => {
  assert.equal(normalizeWriterPath("./src/a.ts"), "src/a.ts");
  assert.equal(normalizeWriterPath("src\\a.ts"), "src/a.ts");
  assert.equal(normalizeWriterPath("src/../a.ts"), "a.ts");
  assert.equal(normalizeWriterPath("../a.ts"), null);
  assert.equal(normalizeWriterPath("/etc/passwd"), null);
  assert.equal(normalizeWriterPath(""), null);
});

test("делегирование требует 2–3 исполнителей с непересекающимися файлами", () => {
  const request = normalizeWriterRequest({
    task: "сделай две страницы",
    assignments: [
      { title: "A", files: ["./src/a.ts", "src/a.ts"], instructions: "сделай A" },
      { title: "B", files: ["src/b.ts"], instructions: "сделай B" },
    ],
  });
  assert.equal(request.assignments.length, 2);
  assert.deepEqual(request.assignments[0]?.files, ["src/a.ts"]);
  assert.throws(
    () => normalizeWriterRequest({
      task: "x",
      assignments: [{ title: "A", files: ["src/a.ts"], instructions: "a" }],
    }),
    /2 до 3/,
  );
  assert.throws(
    () => normalizeWriterRequest({
      task: "x",
      assignments: [
        { title: "A", files: ["src/a.ts"], instructions: "a" },
        { title: "B", files: ["src/a.ts"], instructions: "b" },
      ],
    }),
    /двум исполнителям/,
  );
  assert.throws(
    () => normalizeWriterRequest({
      task: "x",
      assignments: [
        { title: "A", files: ["../a.ts"], instructions: "a" },
        { title: "B", files: ["src/b.ts"], instructions: "b" },
      ],
    }),
    /внутри проекта/,
  );
});

test("исполнитель пишет только в свои файлы, а читает проект свободно", () => {
  const assignment = { title: "A", files: ["src/a.ts"], instructions: "" };
  assert.deepEqual(allowedWriterCall(assignment, "fs.read", { path: "src/other.ts" }), { allowed: true });
  assert.deepEqual(allowedWriterCall(assignment, "fs.write", { path: "./src/a.ts" }), { allowed: true });
  const refused = allowedWriterCall(assignment, "fs.write", { path: "src/other.ts" });
  assert.equal(refused.allowed, false);
  if (!refused.allowed) assert.match(refused.reason, /не входит/);
  const shell = allowedWriterCall(assignment, "terminal.exec", { command: "rm -rf src" });
  assert.equal(shell.allowed, false);
  if (!shell.allowed) assert.match(shell.reason, /недоступен/);
});
