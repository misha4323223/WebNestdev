import test from "node:test";
import assert from "node:assert/strict";
import { memoryChargeMb, memoryStartMb, sandboxMemoryMode } from "./memory-mode.js";

test("режим памяти: по умолчанию по факту, неизвестное значение — ошибка", () => {
  assert.equal(sandboxMemoryMode(undefined), "measured");
  assert.equal(sandboxMemoryMode(""), "measured");
  assert.equal(sandboxMemoryMode("RESERVED"), "reserved");
  assert.throws(() => sandboxMemoryMode("факт"), /SANDBOX_MEMORY_MODE/);
});

test("стартовая доля: до первого замера — половина потолка, не больше 512 и не ниже 256 МБ", () => {
  assert.equal(memoryStartMb(1024, 2048), 512);
  assert.equal(memoryStartMb(256, 2048), 256);
  assert.equal(memoryStartMb(4096, 2048), 512, "стартовая доля не больше бюджета");
  assert.equal(memoryStartMb(64, 2048), 64, "потолок меньше доли — занимаем ровно потолок");
  assert.equal(memoryStartMb(1024, 300), 300, "бюджет меньше доли — занимаем бюджет");
});

test("списание по замеру: пик × 1.3 в пределах [256, потолок] и не выше бюджета", () => {
  assert.equal(memoryChargeMb(20, 256, 2048), 256, "ниже пола не опускаемся");
  assert.equal(memoryChargeMb(300, 1024, 2048), 390);
  assert.equal(memoryChargeMb(900, 1024, 2048), 1024, "выше потолка контейнер не вырастет");
  assert.equal(memoryChargeMb(5000, 4096, 2048), 2048, "бюджет — верхняя граница списания");
});
