import test from "node:test";
import assert from "node:assert/strict";
import {
  TIER_MODEL_ID,
  classifyRouteTask,
  createRunTokenBudget,
  escalationTiers,
  parseRunTokenBudget,
  routeModel,
  runBudgetAnswer,
  runBudgetNotice,
} from "./routing.js";

test("планирование и архитектура предпочитают старшую модель, мелкая правка — дешёвую", () => {
  assert.equal(classifyRouteTask({ mode: "planner", task: "составь план" }), "plan");
  assert.equal(classifyRouteTask({ planning: true, task: "первый запуск" }), "plan");
  assert.equal(classifyRouteTask({ task: "добавь новую схему заказов и миграцию" }), "architecture");
  assert.equal(classifyRouteTask({ task: "исправь API оплаты" }), "architecture", "архитектура важнее механической правки");
  assert.equal(classifyRouteTask({ task: "поправь цвет кнопки" }), "mechanical");
  assert.equal(classifyRouteTask({ task: "сделай сайт для кофейни с меню и формой заказа" }), "default");
  assert.equal(classifyRouteTask({ task: "" }), "default");
});

test("правки кода не уходят на Mini: глагол сам по себе ничего не значит", () => {
  assert.equal(classifyRouteTask({ task: "исправь баг в авторизации" }), "default");
  assert.equal(classifyRouteTask({ task: "замени логику проверки пароля" }), "default");
  assert.equal(classifyRouteTask({ task: "переименуй переменную" }), "default");
  assert.equal(classifyRouteTask({ task: "поправь обработку ошибки в api" }), "architecture", "архитектура важнее");
  assert.equal(classifyRouteTask({ task: "убери стек-трейс из ответа" }), "default");
  assert.equal(classifyRouteTask({ task: "исправь src/lib/auth.ts" }), "default");
  assert.equal(classifyRouteTask({ task: "добавь кнопку входа" }), "mechanical", "косметика остаётся на Mini");
});

test("флаг AGENT_ROUTER_MINI_FOR_CODE возвращает старое поведение роутера", () => {
  assert.equal(classifyRouteTask({ task: "исправь баг в авторизации", miniForCode: true }), "mechanical");
  assert.equal(classifyRouteTask({ task: "замени логику проверки пароля", miniForCode: true }), "mechanical");
  assert.equal(classifyRouteTask({ task: "поправь обработку ошибки в api", miniForCode: true }), "architecture");
});

test("роутер берёт первый доступный уровень и никогда не выдумывает модель", () => {
  assert.deepEqual(routeModel("mechanical", { main: "nestdev", mini: "mini" }), { tier: "mini", id: "mini" });
  assert.deepEqual(routeModel("plan", { main: "nestdev", max: "max" }), { tier: "max", id: "max" });
  assert.deepEqual(routeModel("plan", { main: "nestdev" }), { tier: "main", id: "nestdev" });
  assert.deepEqual(routeModel("mechanical", { main: "nestdev" }), { tier: "main", id: "nestdev" });
  assert.equal(routeModel("default", {}), null);
  assert.equal(TIER_MODEL_ID.main, "nestdev");
});

test("после двух неудачных проверок Mini эскалируется до Max или основной модели", () => {
  assert.deepEqual(escalationTiers("mini"), ["max", "main"]);
  assert.deepEqual(escalationTiers("main"), ["max"]);
  assert.deepEqual(escalationTiers("max"), []);
});

test("лимит запуска выключен пустым значением и не принимает мусор", () => {
  assert.deepEqual(parseRunTokenBudget(undefined), { limit: null, problem: null });
  assert.deepEqual(parseRunTokenBudget(""), { limit: null, problem: null });
  assert.deepEqual(parseRunTokenBudget("0"), { limit: null, problem: null });
  assert.deepEqual(parseRunTokenBudget("50000"), { limit: 50_000, problem: null });
  assert.equal(parseRunTokenBudget("500").limit, null);
  assert.match(parseRunTokenBudget("abc").problem ?? "", /AGENT_RUN_TOKEN_BUDGET/);
});

test("бюджет считает весь запуск и срабатывает ровно на пределе", () => {
  const budget = createRunTokenBudget(10_000);
  assert.equal(budget.exceeded(6_000, 3_999), false);
  assert.equal(budget.exceeded(6_000, 4_000), true);
  assert.equal(budget.remaining(6_000, 5_000), 0);
  assert.equal(budget.remaining(6_000, 1_000), 3_000);
  assert.match(runBudgetNotice(50_000, 50_123), /RUN TOKEN BUDGET REACHED/);
  assert.match(runBudgetNotice(50_000, 50_123), /50000/);
  assert.match(runBudgetAnswer(50_000), /продолжай/);
});
