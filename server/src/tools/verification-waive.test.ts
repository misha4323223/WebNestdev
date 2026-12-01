import test from "node:test";
import assert from "node:assert/strict";
import { getTool } from "../tool-registry.js";
import { waiveReason } from "./verification-waive.js";

/** Инструмент не трогает проект и песочницу: контекст нужен только для формы вызова. */
const context = { projectId: "project", runId: "run", userId: "user" };

test("verification.waive закрывает проверку и возвращает причину", async () => {
  const tool = getTool("verification.waive");
  assert.ok(tool, "инструмент зарегистрирован");
  const output = (await tool.execute!({ reason: "сборка требует токена EAS и сети" }, context)) as {
    ok?: boolean;
    waived?: boolean;
    reason?: string;
    note?: string;
  };
  assert.equal(output.ok, true);
  assert.equal(output.waived, true);
  assert.match(output.reason ?? "", /токена EAS/);
  assert.match(output.note ?? "", /Проверка запуском не выполнена/);
});

test("отказ без причины не закрывает гейт", async () => {
  const tool = getTool("verification.waive");
  await assert.rejects(async () => {
    await tool!.execute!({ reason: "ок" }, context);
  }, /причину/);
});

test("причина нормализуется и ограничивается по длине", () => {
  assert.equal(waiveReason("  сборка   требует  сети  "), "сборка требует сети");
  assert.equal(waiveReason("коротко"), null);
  assert.equal(waiveReason(42), null);
  assert.equal(waiveReason(null), null);
  assert.ok((waiveReason("я".repeat(1000)) ?? "").length <= 400);
});
