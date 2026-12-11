import { test } from "node:test";
import assert from "node:assert/strict";
import { autoVerifyDue, autoVerifyInterval, AUTO_VERIFY_MIN_INTERVAL_MS } from "./verification-policy.js";

/**
 * Пять правок за минуту больше не должны стоить пяти полных сборок: круг проверки идёт не
 * чаще нижней границы, а первая правка запуска проверяется сразу.
 */
test("первая правка запуска проверяется сразу", () => {
  assert.equal(autoVerifyDue(1_700_000_000_000, 0), true);
  assert.equal(autoVerifyDue(0, 0), true);
});

test("правка внутри границы ждёт следующего круга", () => {
  const now = 1_700_000_000_000;
  assert.equal(autoVerifyDue(now, now - 30_000), false);
  assert.equal(autoVerifyDue(now, now - AUTO_VERIFY_MIN_INTERVAL_MS + 1), false);
});

test("проверка идёт снова, когда граница прошла", () => {
  const now = 1_700_000_000_000;
  assert.equal(autoVerifyDue(now, now - AUTO_VERIFY_MIN_INTERVAL_MS), true);
  assert.equal(autoVerifyDue(now, now - AUTO_VERIFY_MIN_INTERVAL_MS - 60_000), true);
});

test("проверка не залипает: неизвестное время и нулевая граница значат «пора»", () => {
  assert.equal(autoVerifyDue(Number.NaN, 1), true);
  assert.equal(autoVerifyDue(1_000, Number.NaN), true);
  assert.equal(autoVerifyDue(1_000, 900, 0), true);
});

test("по умолчанию круг проверки идёт не чаще раза в пять минут", () => {
  assert.equal(AUTO_VERIFY_MIN_INTERVAL_MS, 5 * 60_000);
  assert.equal(autoVerifyInterval({}), AUTO_VERIFY_MIN_INTERVAL_MS);
});

test("границу можно поднять из окружения, но не опустить ниже 30 секунд", () => {
  assert.equal(autoVerifyInterval({ AGENT_AUTO_VERIFY_INTERVAL_MS: "600000" }), 600_000);
  assert.equal(autoVerifyInterval({ AGENT_AUTO_VERIFY_INTERVAL_MS: "1000" }), 30_000);
  assert.equal(autoVerifyInterval({ AGENT_AUTO_VERIFY_INTERVAL_MS: "99999999" }), 3_600_000);
  assert.equal(autoVerifyInterval({ AGENT_AUTO_VERIFY_INTERVAL_MS: "не число" }), AUTO_VERIFY_MIN_INTERVAL_MS);
});
