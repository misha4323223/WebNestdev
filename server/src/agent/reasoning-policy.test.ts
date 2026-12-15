import test from "node:test";
import assert from "node:assert/strict";
import { resolveReasoning } from "./reasoning-policy.js";

const base = { requested: "auto" as const, step: 1, task: "поправь кнопку", mode: "developer" as const };

test("явный выбор пользователя не переопределяется автоматикой", () => {
  assert.equal(resolveReasoning({ ...base, requested: "high" }), "high");
  assert.equal(resolveReasoning({ ...base, requested: "low", task: "сложная архитектурная миграция" }), "low");
  assert.equal(resolveReasoning({ ...base, requested: "medium" }), "medium");
});

test("короткая механическая правка начинается с низкой глубины", () => {
  assert.equal(resolveReasoning(base), "low");
});

test("первый шаг сложной задачи идёт на максимальной глубине", () => {
  assert.equal(resolveReasoning({ ...base, task: "спроектируй архитектуру и миграцию базы" }), "max");
  assert.equal(resolveReasoning({ ...base, task: "x".repeat(700) }), "max");
});

test("max не появляется на рутинных шагах и после ошибки проверки", () => {
  assert.equal(resolveReasoning({ ...base, step: 4, verificationFailures: 1 }), "high");
  assert.equal(resolveReasoning({ ...base, step: 2, task: "сложная архитектурная миграция" }), "medium");
});

test("короткая просьба о продукте не идёт на самой дешёвой глубине", () => {
  assert.equal(resolveReasoning({ ...base, task: "сделай интернет-магазин с корзиной" }), "medium");
  assert.equal(resolveReasoning({ ...base, task: "нужен личный кабинет с оплатой" }), "medium");
  assert.equal(resolveReasoning({ ...base, task: "поправь цвет кнопки" }), "low");
  assert.equal(resolveReasoning({ ...base, task: "поправь цвет кнопки на лендинге" }), "low");
});

test("большой план держит среднюю глубину на первых шагах", () => {
  assert.equal(resolveReasoning({ ...base, step: 2, task: "продолжай", planItems: 6, changedFiles: 1 }), "medium");
  assert.equal(resolveReasoning({ ...base, step: 2, task: "поправь кнопку", planItems: 6, changedFiles: 1 }), "medium");
  assert.equal(resolveReasoning({ ...base, step: 4, task: "поправь кнопку", planItems: 6, changedFiles: 1 }), "low");
});

test("после первой ошибки проверки глубина повышается, второй провал подряд даёт max", () => {
  assert.equal(resolveReasoning({ ...base, step: 4, verificationFailures: 1 }), "high");
  assert.equal(resolveReasoning({ ...base, step: 4, verificationFailures: 2 }), "max");
  assert.equal(resolveReasoning({ ...base, step: 4, verificationFailures: 5 }), "max");
});

test("после начала работы рутинные шаги идут дешевле", () => {
  assert.equal(resolveReasoning({ ...base, step: 3, changedFiles: 1 }), "low");
  assert.equal(resolveReasoning({ ...base, step: 4, task: "сложная архитектурная миграция", changedFiles: 1 }), "low");
});

test("планировщик начинает с максимальной глубины и дольше держит среднюю", () => {
  assert.equal(resolveReasoning({ ...base, mode: "planner", task: "составь план" }), "max");
  assert.equal(resolveReasoning({ ...base, mode: "planner", task: "составь план", step: 2 }), "medium");
  assert.equal(resolveReasoning({ ...base, mode: "planner", task: "составь план", step: 3 }), "low");
});

test("продолжение прерванного запуска начинается с высокой глубины", () => {
  assert.equal(resolveReasoning({ ...base, resumed: true }), "high");
});
