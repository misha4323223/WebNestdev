import test from "node:test";
import assert from "node:assert/strict";
import {
  createJobStallTracker,
  parseJobCpuPercent,
  parseJobLogTimestamp,
  readJobActivity,
  sandboxJobStallMs,
  type JobActivityHost,
} from "./job-stall.js";

const START = Date.parse("2026-12-17T10:00:00.000Z");

test("CPU из docker stats: процент, дробь и отсутствие замера", () => {
  assert.equal(parseJobCpuPercent("12.34%"), 12.34);
  assert.equal(parseJobCpuPercent("0.00%"), 0);
  assert.equal(parseJobCpuPercent("--"), null);
  assert.equal(parseJobCpuPercent(""), null);
});

test("время последней строки читается из docker logs --timestamps", () => {
  const raw = "2026-12-17T10:00:01.123456789Z start\n2026-12-17T10:00:09.5Z last line\n";
  assert.equal(parseJobLogTimestamp(raw), Date.parse("2026-12-17T10:00:09.500Z"));
  assert.equal(parseJobLogTimestamp(""), null);
  assert.equal(parseJobLogTimestamp("line without timestamp"), null);
});

test("срок зависания по умолчанию — 75 секунд, слишком малое значение игнорируется", () => {
  const previous = process.env.SANDBOX_JOB_STALL_MS;
  try {
    delete process.env.SANDBOX_JOB_STALL_MS;
    assert.equal(sandboxJobStallMs(), 75_000);
    process.env.SANDBOX_JOB_STALL_MS = "1000";
    assert.equal(sandboxJobStallMs(), 75_000);
  } finally {
    if (previous === undefined) delete process.env.SANDBOX_JOB_STALL_MS;
    else process.env.SANDBOX_JOB_STALL_MS = previous;
  }
});

test("тишина без CPU дольше порога — задание зависло", () => {
  const tracker = createJobStallTracker(START, 75_000);
  // Логов пока нет, CPU 0.05% — простой копится.
  assert.equal(tracker.observe(START + 45_000, { cpuPercent: 0.05, logAt: null, logsRead: true }), false);
  assert.equal(tracker.observe(START + 75_000, { cpuPercent: 0.05, logAt: null, logsRead: true }), true);
});

test("новый вывод или заметный CPU сбрасывают простой", () => {
  const tracker = createJobStallTracker(START, 75_000);
  const logAt = START + 60_000;
  assert.equal(tracker.observe(logAt, { cpuPercent: 0.1, logAt, logsRead: true }), false);
  // Прошло ещё 70 с после вывода, но CPU работает — не зависло.
  assert.equal(tracker.observe(START + 130_000, { cpuPercent: 18, logAt, logsRead: true }), false);
  // После CPU снова тишина меньше порога — рано.
  assert.equal(tracker.observe(START + 145_000, { cpuPercent: 0, logAt, logsRead: true }), false);
  // Прошло 75 с с последней активности.
  assert.equal(tracker.observe(START + 205_000, { cpuPercent: 0, logAt, logsRead: true }), true);
});

test("неудачный замер логов или CPU задание не убивает", () => {
  const tracker = createJobStallTracker(START, 75_000);
  assert.equal(tracker.observe(START + 200_000, { cpuPercent: null, logAt: null, logsRead: true }), false);
  assert.equal(tracker.observe(START + 200_000, { cpuPercent: 0, logAt: null, logsRead: false }), false);
});

test("readJobActivity собирает CPU и время последнего вывода через docker", async () => {
  const calls: string[][] = [];
  const host: JobActivityHost = {
    async docker(args) {
      calls.push(args);
      if (args[0] === "stats") return { code: 0, stdout: "0.25%\n", stderr: "" };
      return { code: 0, stdout: "2026-12-17T10:00:05.100000000Z hello", stderr: "" };
    },
  };
  const activity = await readJobActivity(host, "wnd-job-p-1");
  assert.deepEqual(activity, { cpuPercent: 0.25, logAt: Date.parse("2026-12-17T10:00:05.100Z"), logsRead: true });
  assert.deepEqual(calls.find(args => args[0] === "logs"), ["logs", "--tail", "1", "--timestamps", "wnd-job-p-1"]);
});
