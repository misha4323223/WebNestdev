import assert from "node:assert/strict";
import test from "node:test";
import type { ProviderToolCall } from "../provider.js";
import { canRunInParallel, concurrencyGate, parallelCalls, startParallelBatch } from "./parallel-tool-calls.js";

const call = (id: string, name: string, args: Record<string, unknown> = {}): ProviderToolCall => ({ id, name, arguments: args });

test("параллельно идут чтения, а правки и особые вызовы — нет", () => {
  assert.equal(canRunInParallel(call("a", "fs.read", { path: "src/a.ts" })), true);
  assert.equal(canRunInParallel(call("b", "fs.grep", { pattern: "x" })), true);
  assert.equal(canRunInParallel(call("c", "terminal.exec", { command: "ls -la" })), true);
  assert.equal(canRunInParallel(call("d", "fs.write", { path: "a", content: "x" })), false);
  assert.equal(canRunInParallel(call("e", "terminal.exec", { command: "npm install" })), false);
  assert.equal(canRunInParallel(call("f", "question.ask", { question: "?" })), false);
  assert.equal(canRunInParallel(call("g", "plan.update", { steps: [] })), false);
  assert.equal(canRunInParallel(call("h", "browser.scenario", {})), false);
});

test("один вызов в шаге не считается параллельным", () => {
  assert.deepEqual(parallelCalls([call("a", "fs.read", { path: "a" })]), []);
  assert.equal(parallelCalls([call("a", "fs.read", { path: "a" }), call("b", "fs.list", {})]).length, 2);
});

test("чтения шага начинаются сразу и не ждут очереди цикла", async () => {
  const started: string[] = [];
  const finish: Record<string, () => void> = {};
  const calls = [call("a", "fs.read", { path: "a" }), call("b", "fs.read", { path: "b" })];
  const batch = startParallelBatch(calls, async item => {
    started.push(item.id);
    await new Promise<void>(resolve => { finish[item.id] = resolve; });
    return { ok: true, id: item.id };
  });
  assert.equal(batch.size, 2);
  // Оба вызова уже идут, хотя цикл ещё ничего не ждал.
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started.sort(), ["a", "b"]);
  finish["a"]?.();
  finish["b"]?.();
  assert.deepEqual(await batch.get(calls[0]!), { ok: true, id: "a" });
  assert.deepEqual(await batch.get(calls[1]!), { ok: true, id: "b" });
});

test("вопрос человеку в шаге отменяет общий запуск", async () => {
  let started = 0;
  const batch = startParallelBatch(
    [call("a", "fs.read", { path: "a" }), call("b", "fs.read", { path: "b" })],
    async () => { started++; return {}; },
    { blocked: true },
  );
  assert.equal(batch.size, 0);
  assert.equal(started, 0);
});

test("ограничитель держит не больше задач одновременно", async () => {
  const gate = concurrencyGate(2);
  let active = 0;
  let peak = 0;
  await Promise.all([1, 2, 3, 4, 5].map(() => gate(async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
  })));
  assert.equal(peak, 2);
  assert.equal(active, 0);
});

test("провал одного вызова не отменяет остальные и не остаётся необработанным", async () => {
  const calls = [call("a", "fs.read", { path: "a" }), call("b", "fs.read", { path: "b" })];
  const batch = startParallelBatch(calls, async item => {
    if (item.id === "a") throw new Error("нет файла");
    return { ok: true };
  });
  await assert.rejects(async () => batch.get(calls[0]!), /нет файла/);
  assert.deepEqual(await batch.get(calls[1]!), { ok: true });
});
