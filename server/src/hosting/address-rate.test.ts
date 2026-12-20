import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateNewAddressLimit,
  formatRetryAfter,
  NEW_ADDRESS_LIMITS,
  newAddressRateLimitMessage,
} from "./address-rate.js";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

test("без событий новый адрес разрешён", () => {
  assert.deepEqual(evaluateNewAddressLimit([], NOW), { allowed: true });
});

test("второй адрес раньше 30 минут блокируется с понятным ожиданием", () => {
  const decision = evaluateNewAddressLimit([{ createdAt: minutesAgo(10) }], NOW);
  assert.equal(decision.allowed, false);
  if (decision.allowed) return;
  assert.equal(decision.reason, "interval");
  assert.equal(decision.retryAfterMs, 20 * 60_000);
  assert.match(newAddressRateLimitMessage(decision), /через 20 мин/);
});

test("через 30 минут после последнего адреса снова можно", () => {
  assert.deepEqual(evaluateNewAddressLimit([{ createdAt: minutesAgo(30) }], NOW), { allowed: true });
  assert.deepEqual(evaluateNewAddressLimit([{ createdAt: minutesAgo(31) }], NOW), { allowed: true });
});

test("четвёртый адрес за сутки блокируется до истечения самого старого", () => {
  const events = [
    { createdAt: minutesAgo(23 * 60) },
    { createdAt: minutesAgo(22 * 60) },
    { createdAt: minutesAgo(45) },
  ];
  const decision = evaluateNewAddressLimit(events, NOW);
  assert.equal(decision.allowed, false);
  if (decision.allowed) return;
  assert.equal(decision.reason, "window");
  assert.equal(decision.retryAfterMs, 60 * 60_000);
  assert.match(newAddressRateLimitMessage(decision), /через 1 ч/);
});

test("события старше 24 часов не считаются", () => {
  const events = [
    { createdAt: minutesAgo(24 * 60 + 1) },
    { createdAt: minutesAgo(24 * 60 + 2) },
    { createdAt: minutesAgo(24 * 60 + 3) },
  ];
  assert.deepEqual(evaluateNewAddressLimit(events, NOW), { allowed: true });
});

test("при четырёх событиях в окне ждём истечения второго, а не только первого", () => {
  const events = [
    { createdAt: minutesAgo(23 * 60) },
    { createdAt: minutesAgo(20 * 60) },
    { createdAt: minutesAgo(18 * 60) },
    { createdAt: minutesAgo(17 * 60) },
  ];
  const decision = evaluateNewAddressLimit(events, NOW);
  assert.equal(decision.allowed, false);
  if (decision.allowed) return;
  // Первое событие истечёт через час, но тогда в окне останется ещё три — ждём второе (через 4 часа).
  assert.equal(decision.retryAfterMs, 4 * 60 * 60_000);
});

test("подпись ожидания переводит минуты и часы", () => {
  assert.equal(formatRetryAfter(1_000), "1 мин");
  assert.equal(formatRetryAfter(59 * 60_000), "59 мин");
  assert.equal(formatRetryAfter(60 * 60_000), "1 ч");
  assert.equal(formatRetryAfter(80 * 60_000), "1 ч 20 мин");
  assert.equal(NEW_ADDRESS_LIMITS.minIntervalMs, 30 * 60_000);
  assert.equal(NEW_ADDRESS_LIMITS.maxPerWindow, 3);
});
