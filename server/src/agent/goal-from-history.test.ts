import test from "node:test";
import assert from "node:assert/strict";
import { isContinuation, lastSubstantiveRequest, resolveObjective } from "./goal-from-history.js";

test("продолжение распознаётся, обычная просьба — нет", () => {
  for (const phrase of ["продолжай", "продолжай!", "да", "ок", "давай дальше", "continue", "go on"]) {
    assert.equal(isContinuation(phrase), true, phrase);
  }
  for (const phrase of ["поправь цвет кнопки", "добавь корзину", "продолжай работу над оплатой"]) {
    assert.equal(isContinuation(phrase), false, phrase);
  }
});

test("с незавершённым планом целью остаётся прошлая просьба", () => {
  const objective = resolveObjective({
    task: "продолжай",
    previousUserMessages: ["Сделай лендинг для студии", "Добавь форму заявки"],
    hasActivePlan: true,
  });
  assert.equal(objective, "Добавь форму заявки");
});

test("незавершённый деплой — тоже работа в процессе, даже без плана шагов", () => {
  assert.equal(
    resolveObjective({
      task: "продолжай",
      previousUserMessages: ["Задеплой сайт студии на свой домен"],
      hasActivePlan: false,
      hasActiveDeploy: true,
    }),
    "Задеплой сайт студии на свой домен",
  );
  assert.equal(
    resolveObjective({
      task: "добавь корзину",
      previousUserMessages: ["Задеплой сайт студии на свой домен"],
      hasActivePlan: false,
      hasActiveDeploy: true,
    }),
    "добавь корзину",
  );
});

test("без плана, без деплоя и без истории цель — сама реплика", () => {
  assert.equal(
    resolveObjective({ task: "продолжай", previousUserMessages: ["сделай сайт"], hasActivePlan: false }),
    "продолжай",
  );
  assert.equal(
    resolveObjective({ task: "продолжай", previousUserMessages: [], hasActivePlan: true }),
    "продолжай",
  );
});

test("новая содержательная просьба всегда становится целью", () => {
  assert.equal(
    resolveObjective({ task: "добавь корзину", previousUserMessages: ["сделай магазин"], hasActivePlan: true }),
    "добавь корзину",
  );
});

test("незавершённая просьба находится и без угадывания точной формы реплики", () => {
  assert.equal(lastSubstantiveRequest(["Сделай лендинг", "продолжай", "да"]), "Сделай лендинг");
  assert.equal(lastSubstantiveRequest(["  ", "Добавь форму"]), "Добавь форму");
  assert.equal(lastSubstantiveRequest(["продолжай"]), undefined);
  assert.equal(lastSubstantiveRequest([]), undefined);
});

test("пустая реплика берёт последнюю просьбу из истории", () => {
  assert.equal(
    resolveObjective({ task: "  ", previousUserMessages: ["сделай сайт"], hasActivePlan: false }),
    "сделай сайт",
  );
});
