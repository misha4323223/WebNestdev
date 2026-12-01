import assert from "node:assert/strict";
import test from "node:test";
import { countWindow, resetProviderWindows, WINDOW_MS, windowKeyCount, windowRate } from "./provider-window.js";

test.beforeEach(() => resetProviderWindows());

const at = (iso: string) => Date.parse(iso);

test("доля считается по окну, а не по всем событиям", () => {
  const now = at("2026-12-01T10:00:00.000Z");
  for (let index = 0; index < 10; index++) countWindow("r", "total", now - 4 * 60_000);
  for (let index = 0; index < 4; index++) countWindow("r", "total", now);
  for (let index = 0; index < 2; index++) countWindow("r", "bad", now);
  const rate = windowRate("r", now);
  assert.equal(rate.total, 14);
  assert.equal(rate.bad, 2);
  assert.ok(rate.share !== null && Math.abs(rate.share - 2 / 14) < 1e-9);
});

test("старые события выпадают из окна, и пустое окно — не ноль отказов", () => {
  const now = at("2026-12-01T10:00:00.000Z");
  countWindow("r", "total", now - 10 * 60_000);
  countWindow("r", "bad", now - 10 * 60_000);
  assert.deepEqual(windowRate("r", now), { total: 0, bad: 0, share: null });
  // Окно шире — те же события снова видны: они не потеряны, а просто вне пяти минут.
  const wide = windowRate("r", now, 15 * 60_000);
  assert.equal(wide.total, 1);
  assert.equal(wide.bad, 1);
  assert.equal(WINDOW_MS, 5 * 60_000);
});

test("память ключей ограничена и не растёт вместе с числом маршрутов", () => {
  const now = at("2026-12-01T10:00:00.000Z");
  for (let index = 0; index < 260; index++) countWindow("key-" + index, "total", now);
  assert.ok(windowKeyCount() <= 200, "ключей в окне должно быть не больше 200");
  // Последние наблюдённые остаются: вытесняются самые давние.
  assert.equal(windowRate("key-259", now).total, 1);
});

test("сброс очищает окно между прогонами", () => {
  const now = at("2026-12-01T10:00:00.000Z");
  countWindow("r", "total", now);
  resetProviderWindows();
  assert.deepEqual(windowRate("r", now), { total: 0, bad: 0, share: null });
});
