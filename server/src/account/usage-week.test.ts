import test from "node:test";
import assert from "node:assert/strict";
import { platformDay, platformDaysBack, platformWeekDays, platformWeekStart, previousDay } from "./usage-week.js";

test("сутки платформы меняются в полночь по Москве, а не по UTC", () => {
  assert.equal(platformDay(new Date("2026-12-18T20:59:59.000Z")), "2026-12-18");
  assert.equal(platformDay(new Date("2026-12-18T21:00:00.000Z")), "2026-12-19");
  assert.equal(platformDay(new Date("2026-12-18T22:30:00.000Z")), "2026-12-19");
});

test("неделя начинается в понедельник 00:00 по Москве", () => {
  // Воскресенье 23:30 UTC — уже понедельник 02:30 по Москве: начинается новая неделя.
  const mondayMoscow = new Date("2026-12-20T23:30:00.000Z");
  assert.equal(platformDay(mondayMoscow), "2026-12-21");
  assert.equal(platformWeekStart(mondayMoscow), "2026-12-21");
  assert.deepEqual(platformWeekDays(mondayMoscow), ["2026-12-21"]);
  const sundayMoscow = new Date("2026-12-20T20:30:00.000Z");
  assert.equal(platformWeekStart(sundayMoscow), "2026-12-14");
});

test("последние дни и предыдущая дата считаются по календарю платформы", () => {
  const now = new Date("2026-12-18T22:30:00.000Z");
  assert.deepEqual(platformDaysBack(3, now), ["2026-12-17", "2026-12-18", "2026-12-19"]);
  assert.equal(previousDay("2026-01-01"), "2025-12-31");
});
