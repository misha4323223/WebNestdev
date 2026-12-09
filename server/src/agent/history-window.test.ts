import test from "node:test";
import assert from "node:assert/strict";
import type { ChatMessage } from "../types.js";
import { historyWindowSize, windowHistory } from "./history-window.js";

const user = (text: string): ChatMessage => ({ role: "user", content: text });
const assistant = (text: string): ChatMessage => ({ role: "assistant", content: text });
const tool = (id: string): ChatMessage => ({ role: "tool", content: "{}", tool_call_id: id });

test("короткая история не режется", () => {
  const messages = [user("задача"), assistant("ответ")];
  const result = windowHistory(messages, 10);
  assert.equal(result.messages, messages);
  assert.equal(result.dropped, 0);
});

test("окно начинается с реплики пользователя, а не с середины шага", () => {
  const call: ChatMessage = { role: "assistant", content: "", tool_calls: [{ id: "c1", name: "fs.read", arguments: {} }] };
  const messages = [user("старое"), assistant("старый ответ"), call, tool("c1"), user("новое"), assistant("готово")];
  const result = windowHistory(messages, 3);
  assert.equal(result.messages[0]?.role, "user");
  assert.equal(result.messages[0]?.content, "новое");
  assert.equal(result.dropped, 4);
});

test("окно никогда не начинается с результата инструмента", () => {
  const messages = [tool("c0"), assistant("a"), tool("c1"), assistant("b"), tool("c2")];
  const result = windowHistory(messages, 2);
  assert.notEqual(result.messages[0]?.role, "tool");
  assert.equal(result.messages.at(-1)?.role, "tool", "последнее сообщение сохраняется");
});

test("некорректный предел не режет историю", () => {
  const messages = [user("a"), assistant("b"), user("c")];
  assert.equal(windowHistory(messages, 0).messages.length, 3);
  assert.equal(windowHistory(messages, -5).messages.length, 3);
  assert.equal(windowHistory(messages, Number.NaN).messages.length, 3);
});

test("размер окна из окружения: по умолчанию 400, мусор игнорируется", () => {
  assert.equal(historyWindowSize(undefined), 400);
  assert.equal(historyWindowSize(""), 400);
  assert.equal(historyWindowSize("abc"), 400);
  assert.equal(historyWindowSize("5"), 400);
  assert.equal(historyWindowSize("600"), 600);
  assert.equal(historyWindowSize("999999"), 5_000);
});
