import test from "node:test";
import assert from "node:assert/strict";
import {
  reconcileHealthStats,
  recordReconcileResult,
  resetReconcileHealth,
  type ReconcileHealthStats,
} from "./reconcile-health.js";

test("до первого прохода состояние «не измерено», а не «хорошо»", () => {
  resetReconcileHealth();
  const stats: ReconcileHealthStats = reconcileHealthStats();
  assert.equal(stats.lastAt, null);
  assert.equal(stats.runs, 0);
  assert.equal(stats.errorsTotal, 0);
});

test("записывает последний проход и копит ошибки с запуска", () => {
  resetReconcileHealth();
  const first = recordReconcileResult({ sitesChecked: 4, orphanDirectoriesRemoved: 5, errors: 1 }, new Date("2026-12-02T19:00:00Z"));
  assert.equal(first.lastAt, "2026-12-02T19:00:00.000Z");
  assert.equal(first.errors, 1);
  assert.equal(first.removed, 5);
  assert.equal(first.errorsTotal, 1);

  const second = recordReconcileResult({ sitesChecked: 4, orphanDirectoriesRemoved: 0, errors: 0 }, new Date("2026-12-02T20:00:00Z"));
  assert.equal(second.lastAt, "2026-12-02T20:00:00.000Z");
  assert.equal(second.errors, 0, "последний проход чист");
  assert.equal(second.errorsTotal, 1, "прошлая ошибка не теряется");
  assert.equal(second.runs, 2);
  assert.equal(second.removed, 0);
});

test("reset возвращает исходное состояние", () => {
  recordReconcileResult({ sitesChecked: 1, orphanDirectoriesRemoved: 1, errors: 1 });
  resetReconcileHealth();
  const stats = reconcileHealthStats();
  assert.equal(stats.lastAt, null);
  assert.equal(stats.errorsTotal, 0);
  assert.equal(stats.runs, 0);
});
