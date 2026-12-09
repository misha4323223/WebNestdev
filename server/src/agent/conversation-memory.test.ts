import test from "node:test";
import assert from "node:assert/strict";
import { parseConversationMemory, serializeConversationMemory } from "./conversation-memory.js";
import { CHAPTER_LIMITS } from "./history-chapters.js";

test("память переживает сериализацию без потерь", () => {
  const store = {
    requests: ["сделай лендинг для клиники", "добавь форму заявки"],
    answers: ["готово"],
    actions: ["fs.edit src/App.tsx"],
    tools: ["fs.read src/App.tsx → прочитано"],
  };
  const raw = serializeConversationMemory(store);
  assert.deepEqual(parseConversationMemory(raw), store);
});

test("пустая и битая память — это отсутствие памяти, а не ошибка", () => {
  assert.equal(parseConversationMemory(""), undefined);
  assert.equal(parseConversationMemory("   "), undefined);
  assert.equal(parseConversationMemory("{"), undefined);
  assert.equal(parseConversationMemory('"строка"'), undefined);
  assert.equal(parseConversationMemory('{"requests":"не массив"}')?.requests.length, 0);
  assert.equal(serializeConversationMemory(undefined), "");
  assert.equal(
    serializeConversationMemory({ requests: [], answers: [], actions: [], tools: [] }),
    "",
  );
});

test("квоты и форма восстанавливаются из сохранённого", () => {
  const store = {
    requests: Array.from({ length: CHAPTER_LIMITS.requests + 5 }, (_, index) => "просьба " + index),
    answers: ["ответ"],
    actions: [],
    tools: [],
  };
  const parsed = parseConversationMemory(serializeConversationMemory(store));
  assert.equal(parsed?.requests.length, CHAPTER_LIMITS.requests);
  // Обрезаются самые старые: новые записи важнее.
  assert.equal(parsed?.requests.at(-1), "просьба " + (CHAPTER_LIMITS.requests + 4));
});
