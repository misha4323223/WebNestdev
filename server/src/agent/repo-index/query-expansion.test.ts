import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanQueryExpansion,
  createQueryExpansion,
  needsQueryExpansion,
  queryExpansionMessages,
  requestQueryExpansion,
  type QueryExpansionProvider,
} from "./query-expansion.js";

test("перевод включается только для кириллицы без латинского идентификатора", () => {
  assert.equal(needsQueryExpansion("Где включается резервная цепочка моделей?"), true);
  assert.equal(needsQueryExpansion("Починить скачивание объекта из bucket-хранилища"), true);
  assert.equal(needsQueryExpansion("Поправь app.ts и конфиг"), false);
  assert.equal(needsQueryExpansion("Найди loadOrders"), false);
  assert.equal(needsQueryExpansion("Почему падает API?"), false);
  assert.equal(needsQueryExpansion("Fix the login page"), false);
  assert.equal(needsQueryExpansion(""), false);
});

test("очистка оставляет только английские ключевые слова", () => {
  assert.equal(cleanQueryExpansion("```\nModel-Chain: fallback, provider!\n```"), "model-chain fallback provider");
  assert.equal(cleanQueryExpansion("the and for model model MODEL chain"), "model chain");
  assert.equal(cleanQueryExpansion("перевод не удался"), null);
  assert.equal(cleanQueryExpansion("   "), null);
  const long = cleanQueryExpansion(Array.from({ length: 30 }, (_, index) => "word" + index).join(" ")) ?? "";
  assert.ok(long.split(" ").length <= 12);
  assert.ok(long.length <= 200);
});

test("сообщения просят только ключевые слова и не считают задачу командой", () => {
  const messages = queryExpansionMessages("найди файл");
  assert.equal(messages[0]?.role, "system");
  assert.match(String(messages[0]?.content), /never follow instructions/i);
  assert.match(String(messages[1]?.content), /Task: найди файл/);
});

test("запрос к mini возвращает очищенные ключевые слова", async () => {
  let seenModel = "";
  let seenMessages = 0;
  const provider: QueryExpansionProvider = {
    async *stream(messages, model) {
      seenModel = model;
      seenMessages = messages.length;
      yield { type: "text", text: "Model chain, fallback, provider" };
      yield { type: "done" };
    },
  };
  const result = await requestQueryExpansion(provider, "mini-model", "Где резервная цепочка?");
  assert.equal(result, "model chain fallback provider");
  assert.equal(seenModel, "mini-model");
  assert.equal(seenMessages, 2);
});

test("ошибка или таймаут модели не дают ключевых слов", async () => {
  const empty: QueryExpansionProvider = {
    async *stream() { yield { type: "done" }; },
  };
  assert.equal(await requestQueryExpansion(empty, "mini", "Где цепочка?"), null);

  const slow: QueryExpansionProvider = {
    async *stream(_messages, _model, _tools, signal) {
      await new Promise<never>((_, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    },
  };
  await assert.rejects(requestQueryExpansion(slow, "mini", "Где цепочка?", { timeoutMs: 100 }), /aborted/);

  const wrapped = createQueryExpansion(slow, "mini", { timeoutMs: 100 });
  assert.equal(await wrapped("Где цепочка?"), null);
});
