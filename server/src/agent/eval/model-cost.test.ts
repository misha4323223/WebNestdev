import assert from "node:assert/strict";
import test from "node:test";
import { costRubForUsage, evalTokenPrices } from "./model-cost.js";

test("цена основной модели взята из каталога провайдера", () => {
  const prices = evalTokenPrices("nestdev");
  assert.ok(prices);
  assert.deepEqual(prices, { input: 2.39, output: 23.86, cached: 0.119 });
  assert.equal(evalTokenPrices("mini"), null, "неподтверждённая цена не выдумывается");
});

test("стоимость считает вход, кэш и выход по отдельным ставкам", () => {
  const prices = { input: 2, output: 20, cached: 0.5 };
  const rub = costRubForUsage({ input: 1_000_000, output: 1_000_000, cached: 400_000 }, prices);
  assert.equal(rub, 0.6 * 2 + 0.4 * 0.5 + 20);
});

test("кэш не может быть больше входа и не даёт отрицательной цены", () => {
  const rub = costRubForUsage({ input: 10, output: 0, cached: 50 }, { input: 1, output: 1, cached: 0 });
  assert.ok(rub >= 0);
});
