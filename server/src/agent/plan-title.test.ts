import test from "node:test";
import assert from "node:assert/strict";
import { cleanPlanTitle, MAX_PLAN_TITLE_CHARS } from "./plan-title.js";

test("повторяющаяся фраза в заголовке плана сворачивается до одного раза", () => {
  assert.equal(cleanPlanTitle("Создать форму Создать форму Создать форму"), "Создать форму");
  assert.equal(cleanPlanTitle("Check the API Check the API Check the API"), "Check the API");
});

test("серия одинаковых слов сворачивается, обычный заголовок не меняется", () => {
  assert.equal(cleanPlanTitle("Проверить Проверить Проверить Проверить"), "Проверить");
  assert.equal(cleanPlanTitle("Проверить, проверить, ПРОВЕРИТЬ"), "Проверить,");
  assert.equal(cleanPlanTitle("Сделать форму и проверить отправку"), "Сделать форму и проверить отправку");
  assert.equal(cleanPlanTitle("Очень очень длинный план"), "Очень очень длинный план");
});

test("серия одинаковых символов и длинный заголовок ограничиваются", () => {
  assert.equal(cleanPlanTitle("??????????????"), "??");
  assert.equal(cleanPlanTitle("   "), "");
  assert.equal(cleanPlanTitle("шаг ".repeat(100)), "шаг");
  const long = Array.from({ length: 80 }, (_, index) => "слово" + index).join(" ");
  assert.equal(cleanPlanTitle(long).length, MAX_PLAN_TITLE_CHARS);
});
