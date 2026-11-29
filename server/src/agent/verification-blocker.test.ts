import assert from "node:assert/strict";
import test from "node:test";
import { PlanWorkRefusedError } from "./plan-work-guard.js";
import {
  blockedVerificationNotice,
  verificationBlockerFromError,
  verificationBlockerFromOutput,
  withBlockedVerificationNote,
} from "./verification-blocker.js";

const PLAN_REASON =
  "Тариф не позволяет собирать серверный проект: контейнерный preview доступен только на «Премиуме». " +
  "На этом тарифе агент собирает статику и serverless-функции. Уберите серверный запуск или перейдите на «Премиум».";

test("отказ тарифа из инструмента распознаётся по коду, а не по тексту", () => {
  const blocker = verificationBlockerFromError(new PlanWorkRefusedError(PLAN_REASON));
  assert.deepEqual(blocker, { code: "PLAN_FEATURE_REQUIRED", reason: PLAN_REASON });
});

test("ошибка контейнерного preview — тот же отказ по тарифу", async () => {
  const { ContainerPreviewPlanError } = await import("../preview/types.js");
  const blocker = verificationBlockerFromError(new ContainerPreviewPlanError());
  assert.equal(blocker?.code, "PLAN_FEATURE_REQUIRED");
  assert.match(blocker?.reason ?? "", /Премиум/);
});

test("настоящая ошибка сборки не считается отказом тарифа", () => {
  for (const error of [
    new Error("error TS2307: Cannot find module './App'"),
    new Error("npm ERR! Missing script: \"build\""),
    new Error("Превью не запустилось: контейнер завершился с кодом 1"),
  ]) {
    assert.equal(verificationBlockerFromError(error), null, error.message);
  }
});

test("отказ в результате инструмента виден и без исключения", () => {
  const blocker = verificationBlockerFromOutput({ ok: false, code: "PLAN_FEATURE_REQUIRED", error: PLAN_REASON });
  assert.equal(blocker?.code, "PLAN_FEATURE_REQUIRED");
  // Без кода формулировка тарифа всё равно распознаётся: инструмент мог вернуть только текст.
  const byText = verificationBlockerFromOutput({ ok: false, reason: PLAN_REASON });
  assert.equal(byText?.code, "PLAN_FEATURE_REQUIRED");
  assert.equal(verificationBlockerFromOutput({ ok: false, error: "тесты не прошли" }), null);
});

test("модели прямо сказано не повторять проверку и закончить работу", () => {
  const notice = blockedVerificationNotice({ code: "PLAN_FEATURE_REQUIRED", reason: PLAN_REASON });
  assert.match(notice, /BLOCKED BY PLAN/);
  assert.match(notice, /Повторять сборку, dev-сервер или preview бесполезно/);
  assert.match(notice, /Заканчивайте работу/);
});

test("финальный ответ называет причину один раз, не переписывая ответ модели", () => {
  const blocker = { code: "PLAN_FEATURE_REQUIRED", reason: PLAN_REASON };
  const answer = withBlockedVerificationNote("Сделал страницу и API.", blocker);
  assert.match(answer, /^Сделал страницу и API\./);
  assert.match(answer, /Проверка запуском не выполнена/);
  assert.equal(answer.split("Проверка запуском не выполнена").length, 2);
  // Модель уже объяснила ограничение — вторая пометка не нужна.
  assert.equal(
    withBlockedVerificationNote("Готово. Запуск требует «Премиума».", blocker),
    "Готово. Запуск требует «Премиума».",
  );
  // Пустой ответ не остаётся пустым: пользователь видит хотя бы причину.
  assert.match(withBlockedVerificationNote("", blocker), /Проверка запуском не выполнена/);
});
