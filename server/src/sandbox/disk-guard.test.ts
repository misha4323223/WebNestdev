import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_DISK_GROWTH_LIMIT_PERCENT,
  DiskGrowthLimitError,
  assertDiskCanGrow,
  diskGrowthLimitPercent,
  diskGrowthLimitReason,
  diskUsedPercentForGuard,
  resetDiskGuardCacheForTests,
  usedPercentOf,
} from "./disk-guard.js";

test("занятость считается по доступным блокам, как в health", () => {
  assert.equal(usedPercentOf({ blocks: 100, bavail: 15 }), 85);
  assert.equal(usedPercentOf({ blocks: 100, bavail: 20 }), 80);
  assert.equal(usedPercentOf({ blocks: 100, bavail: 100 }), 0);
  assert.equal(usedPercentOf({ blocks: 0, bavail: 0 }), null);
  assert.equal(usedPercentOf({ blocks: Number.NaN, bavail: 1 }), null);
});

test("порог по умолчанию 85 % и не выходит за 50–99", () => {
  assert.equal(DEFAULT_DISK_GROWTH_LIMIT_PERCENT, 85);
  assert.equal(diskGrowthLimitPercent(undefined), 85);
  assert.equal(diskGrowthLimitPercent("90"), 90);
  assert.equal(diskGrowthLimitPercent("10"), 50);
  assert.equal(diskGrowthLimitPercent("150"), 99);
  // Битое значение не отключает тормоз: остаётся порог по умолчанию.
  assert.equal(diskGrowthLimitPercent("abc"), 85);
  assert.equal(diskGrowthLimitPercent("0"), 85);
});

test("на 85 % растущая операция отказывает, на 84 % — нет", async () => {
  resetDiskGuardCacheForTests();
  const measure = async () => 84;
  assert.equal(await diskGrowthLimitReason({ root: "/tmp/guard-a", deps: { measure } }), null);
  await assertDiskCanGrow({ root: "/tmp/guard-a", deps: { measure } });

  resetDiskGuardCacheForTests();
  const full = async () => 85;
  await assert.rejects(
    assertDiskCanGrow({ root: "/tmp/guard-b", deps: { measure: full } }),
    (error: unknown) => {
      assert.ok(error instanceof DiskGrowthLimitError);
      assert.equal(error.code, "DISK_GROWTH_LIMIT");
      assert.equal(error.statusCode, 507);
      assert.equal(error.usedPercent, 85);
      assert.equal(error.limitPercent, 85);
      // Текст должен говорить, что удаление файлов работает: иначе тормоз читается как полный отказ.
      assert.match(error.message, /Удаление файлов/);
      return true;
    },
  );
});

test("неизмеренный раздел не блокирует работу", async () => {
  resetDiskGuardCacheForTests();
  const measure = async () => null;
  assert.equal(await diskGrowthLimitReason({ root: "/tmp/guard-c", deps: { measure } }), null);
  await assertDiskCanGrow({ root: "/tmp/guard-c", deps: { measure } });
});

test("замер кэшируется на несколько секунд, чтобы не дёргать statfs на каждый вызов", async () => {
  resetDiskGuardCacheForTests();
  let calls = 0;
  let now = 1_000;
  const measure = async () => {
    calls++;
    return 20;
  };
  const deps = { measure, now: () => now };
  assert.equal(await diskUsedPercentForGuard("/tmp/guard-d", deps), 20);
  now += 4_000;
  assert.equal(await diskUsedPercentForGuard("/tmp/guard-d", deps), 20);
  assert.equal(calls, 1);
  now += 2_000;
  assert.equal(await diskUsedPercentForGuard("/tmp/guard-d", deps), 20);
  assert.equal(calls, 2);
});
