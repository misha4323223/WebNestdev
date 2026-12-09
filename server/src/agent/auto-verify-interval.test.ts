import { test } from "node:test";
import assert from "node:assert/strict";
import { autoVerifyDue, AUTO_VERIFY_MIN_INTERVAL_MS } from "./verification-policy.js";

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
