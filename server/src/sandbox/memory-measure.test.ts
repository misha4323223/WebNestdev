import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryProbe, parseMemUsageMb } from "./memory-measure.js";

test("docker stats: MiB и GiB переводятся в мегабайты", () => {
  assert.equal(parseMemUsageMb("23.5MiB / 1GiB"), 23.5);
  assert.equal(Math.round(parseMemUsageMb("1GiB / 2GiB") ?? 0), 1024);
  assert.equal(parseMemUsageMb("0B / 1GiB"), 0);
  assert.equal(parseMemUsageMb("мусор"), null);
});

test("проба запоминает пик, не дублирует контейнер и замолкает после остановки", async () => {
  let calls = 0;
  const values = [120, 340, 250];
  const probe = createMemoryProbe(
    async () => values[Math.min(calls++, values.length - 1)] ?? null,
    { firstMs: 5, intervalMs: 5 },
  );
  probe.track("wnd-cmd-1-abcd");
  probe.track("wnd-cmd-1-abcd");
  await new Promise(resolve => setTimeout(resolve, 40));
  probe.stop();
  const samplesAtStop = probe.samples;
  await new Promise(resolve => setTimeout(resolve, 20));

  assert.equal(probe.peakMb, 340, "пик, а не последняя выборка");
  assert.ok(samplesAtStop >= 2, "замер идёт несколько раз за время работы");
  assert.equal(probe.samples, samplesAtStop, "после остановки выборок не добавляется");

  probe.track("wnd-cmd-2-abcd");
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(probe.samples, samplesAtStop, "остановленная проба не следит за новыми контейнерами");
});
