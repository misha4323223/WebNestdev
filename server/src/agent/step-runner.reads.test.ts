import test from "node:test";
import assert from "node:assert/strict";
import type { ChatMessage } from "../types.js";
import { trimmedReadPaths } from "./step-runner.js";

const call = (id: string, name: string, args: Record<string, unknown>) => ({ id, name, arguments: args });

function history(): ChatMessage[] {
  return [
    { role: "user", content: "поправь кнопку" },
    { role: "assistant", content: "", tool_calls: [call("c1", "fs.read", { path: "./src/App.tsx", lineStart: 1 })] },
    { role: "tool", tool_call_id: "c1", content: "x".repeat(4000) },
    { role: "assistant", content: "", tool_calls: [call("c2", "fs.read", { path: "src/main.ts" })] },
    { role: "tool", tool_call_id: "c2", content: "y".repeat(4000) },
  ];
}

test("выброшенное и сокращённое чтение попадают в сброс кэша", () => {
  const before = history();
  const dropped: ChatMessage[] = before.slice(0, 2).concat(before.slice(0, 1).map(() => ({ role: "user", content: "поправь кнопку" })));
  // Результат c1 вырезан целиком, результат c2 сокращён до головы и хвоста.
  const after: ChatMessage[] = [
    before[0],
    before[1],
    before[3],
    { role: "tool", tool_call_id: "c2", content: "y".repeat(1200) },
  ];
  assert.deepEqual(trimmedReadPaths(before, after).sort(), ["src/App.tsx", "src/main.ts"]);
  assert.ok(dropped.length > 0);
});

test("нетронутые чтения и вызовы без результата кэш не сбрасывают", () => {
  const before = history();
  const untouched: ChatMessage[] = [
    ...before,
    { role: "assistant", content: "", tool_calls: [call("c3", "fs.read", { path: "src/pending.ts" })] },
  ];
  assert.deepEqual(trimmedReadPaths(before, untouched), [], "результат c3 ещё не пришёл");

  const same: ChatMessage[] = before.map(message => ({ ...message }));
  assert.deepEqual(trimmedReadPaths(before, same), []);
});

test("кэш сбрасывается только для fs.read, а не для любого вызова", () => {
  const before: ChatMessage[] = [
    { role: "assistant", content: "", tool_calls: [call("c1", "fs.grep", { path: "src" })] },
    { role: "tool", tool_call_id: "c1", content: "совпадения" },
  ];
  assert.deepEqual(trimmedReadPaths(before, []), []);
});
