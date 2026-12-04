import test from "node:test";
import assert from "node:assert/strict";
import type { AgentRunRequest } from "../../types.js";
import type { Provider, ProviderChunk } from "../../provider.js";
import { createWriterRunner, parseWriterResult } from "./writer-runner.js";

function providerFrom(steps: ProviderChunk[][]): Provider {
  let index = 0;
  return {
    async *stream() {
      const chunks = steps[index] ?? [];
      index += 1;
      for (const chunk of chunks) yield chunk;
    },
  };
}

const request = {
  projectId: "p",
  userId: "u",
  messages: [{ role: "user", content: "сделай две страницы" }],
} as AgentRunRequest;

test("итог исполнителя читается из JSON, в том числе в ```json", () => {
  assert.deepEqual(parseWriterResult('{"ok":false,"summary":"нет доступа"}'), { ok: false, summary: "нет доступа" });
  assert.deepEqual(parseWriterResult('```json\n{"ok":true,"summary":"готово"}\n```'), { ok: true, summary: "готово" });
  assert.equal(parseWriterResult("просто текст").ok, true);
  assert.equal(parseWriterResult("").ok, false);
});

test("исполнитель с отдельным контекстом пишет только в свои файлы", async () => {
  const executed: string[] = [];
  let usage = 0;
  const provider = providerFrom([
    [{ type: "tool_call", call: { id: "1", name: "fs.write", arguments: { path: "./src/a.ts", content: "x" } } }],
    [{ type: "text", text: '{"ok":true,"summary":"A готов"}' }],
    [{ type: "tool_call", call: { id: "2", name: "fs.write", arguments: { path: "src/a.ts", content: "hack" } } }],
    [{ type: "text", text: '{"ok":false,"summary":"нельзя"}' }],
  ]);
  const runner = createWriterRunner({
    provider,
    model: "test",
    runId: "run",
    request,
    emit: () => {},
    execute: async call => {
      executed.push(String(call.arguments.path));
      return { ok: true };
    },
    onUsage: () => {
      usage += 1;
    },
  });
  const results = await runner({
    task: "сделай две страницы",
    assignments: [
      { title: "A", files: ["src/a.ts"], instructions: "сделай A" },
      { title: "B", files: ["src/b.ts"], instructions: "сделай B" },
    ],
  });
  assert.deepEqual(executed, ["./src/a.ts"], "второй исполнитель не должен писать в чужой файл");
  assert.equal(results[0]?.ok, true);
  assert.deepEqual(results[0]?.changedFiles, ["src/a.ts"]);
  assert.equal(results[0]?.summary, "A готов");
  assert.equal(results[1]?.ok, false);
  assert.deepEqual(results[1]?.changedFiles, []);
  assert.equal(usage, 4, "расход каждого шага входит в общий расход запуска");
});
