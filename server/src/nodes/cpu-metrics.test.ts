import test from "node:test";
import assert from "node:assert/strict";
import { cpuPercentBetween, createCpuSampler, parseProcStat } from "./cpu-metrics.js";

test("parseProcStat читает строку cpu и складывает idle с iowait", () => {
  const stat = parseProcStat("cpu  10 0 5 80 5 0 0 0 0 0\ncpu0 1 2 3 4\n");
  assert.deepEqual(stat, { total: 100, idle: 85 });
  assert.equal(parseProcStat("intr 12345"), null);
  assert.equal(parseProcStat("cpu"), null);
});

test("cpuPercentBetween считает занятость по разнице снимков", () => {
  assert.equal(cpuPercentBetween({ total: 100, idle: 85 }, { total: 200, idle: 155 }), 30);
  assert.equal(cpuPercentBetween({ total: 100, idle: 85 }, { total: 100, idle: 85 }), null);
  // Округление до 0.1 и границы 0..100.
  assert.equal(cpuPercentBetween({ total: 0, idle: 0 }, { total: 300, idle: 200 }), 33.3);
  assert.equal(cpuPercentBetween({ total: 0, idle: 0 }, { total: 100, idle: 0 }), 100);
});

test("сэмплер кэширует результат на TTL и молчит без пары снимков", () => {
  let now = 1_000_000;
  let total = 1000;
  let idle = 800;
  let reads = 0;
  const sample = createCpuSampler({
    now: () => now,
    loadAvg: () => 0.42,
    cpuCores: () => 4,
    readStat: () => {
      reads += 1;
      return `cpu  ${total - idle} 0 0 ${idle} 0 0 0 0 0 0\n`;
    },
  });

  // Первый снимок: пары ещё нет — null, а не ложный ноль.
  assert.deepEqual(sample("node-1"), { cpuPercent: null, loadAvg1m: 0.42, cpuCores: 4 });
  // В пределах TTL повторное чтение не делается.
  now += 5_000;
  assert.deepEqual(sample("node-1"), { cpuPercent: null, loadAvg1m: 0.42, cpuCores: 4 });
  assert.equal(reads, 1);

  // Следующий снимок после TTL: +100 total, +20 idle → 80 % занятости.
  now += 15_000;
  total = 1100;
  idle = 820;
  assert.deepEqual(sample("node-1"), { cpuPercent: 80, loadAvg1m: 0.42, cpuCores: 4 });
  assert.equal(reads, 2);
});

test("сэмплер возвращает null, если /proc/stat недоступен", () => {
  let now = 2_000_000;
  const sample = createCpuSampler({
    now: () => now,
    loadAvg: () => 1.5,
    cpuCores: () => 2,
    readStat: () => null,
  });
  assert.deepEqual(sample("node-2"), { cpuPercent: null, loadAvg1m: 1.5, cpuCores: 2 });
  now += 20_000;
  assert.deepEqual(sample("node-2"), { cpuPercent: null, loadAvg1m: 1.5, cpuCores: 2 });
});
