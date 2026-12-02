import test from "node:test";
import assert from "node:assert/strict";
import { createProcessGuards, type ProcessGuardEvent, type ProcessGuardOptions } from "./process-guards.js";

function harness(overrides: Partial<ProcessGuardOptions> = {}) {
  const logs: ProcessGuardEvent[] = [];
  const shutdowns: string[] = [];
  const exits: number[] = [];
  const timers: Array<() => void> = [];
  const guards = createProcessGuards({
    log: event => logs.push(event),
    shutdown: origin => { shutdowns.push(origin); },
    exit: code => { exits.push(code); },
    schedule: callback => { timers.push(callback); },
    ...overrides,
  });
  return { guards, logs, shutdowns, exits, timers };
}

test("первый reject: один лог, одна остановка, выход не форсируется сразу", () => {
  const { guards, logs, shutdowns, exits, timers } = harness();
  guards.onUnhandledRejection(new Error("нет catch"));

  assert.equal(logs.length, 1);
  assert.equal(logs[0]?.origin, "unhandledRejection");
  assert.equal(logs[0]?.reason, "нет catch");
  assert.match(logs[0]?.stack ?? "", /нет catch/);
  assert.deepEqual(shutdowns, ["unhandledRejection"]);
  assert.deepEqual(exits, []);
  assert.equal(timers.length, 1);
  assert.equal(guards.started(), true);
});

test("повторная авария только логируется, остановка не повторяется", () => {
  const { guards, logs, shutdowns, exits, timers } = harness();
  guards.onUnhandledRejection(new Error("первая"));
  guards.onUnhandledRejection(new Error("вторая"));
  guards.onUncaughtException(new Error("третья"));

  assert.deepEqual(logs.map(event => event.reason), ["первая", "вторая", "третья"]);
  assert.deepEqual(shutdowns, ["unhandledRejection"]);
  assert.equal(timers.length, 1);
  assert.deepEqual(exits, []);
});

test("страховочный таймер завершает процесс с кодом 1", () => {
  const { guards, timers, exits } = harness();
  guards.onUncaughtException(new Error("зависло"));
  timers[0]?.();

  assert.deepEqual(exits, [1]);
});

test("остановка бросила исключение: выходим сразу с кодом 1", () => {
  const { guards, exits } = harness({ shutdown: () => { throw new Error("закрытие упало"); } });
  guards.onUnhandledRejection(new Error("авария"));

  assert.deepEqual(exits, [1]);
});

test("ошибка лога не мешает остановке", () => {
  const { guards, shutdowns } = harness({ log: () => { throw new Error("stdout закрыт"); } });
  guards.onUnhandledRejection(new Error("авария"));

  assert.deepEqual(shutdowns, ["unhandledRejection"]);
});

test("не-Error значение: текст через String, стека нет", () => {
  const { guards, logs } = harness();
  guards.onUnhandledRejection("строка вместо ошибки");

  assert.equal(logs[0]?.reason, "строка вместо ошибки");
  assert.equal(logs[0]?.stack, null);
});

test("uncaughtException идёт тем же путём, что и reject", () => {
  const { guards, logs, shutdowns } = harness();
  guards.onUncaughtException(new Error("throw в таймере"));

  assert.equal(logs[0]?.origin, "uncaughtException");
  assert.deepEqual(shutdowns, ["uncaughtException"]);
});
