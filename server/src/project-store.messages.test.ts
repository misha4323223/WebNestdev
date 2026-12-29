import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendConversationMessages, conversationHeader, createConversation, createProject, deleteProject, getConversation, loadConversationHistory } from "./project-store.js";
import type { ReasoningBlock } from "./types.js";

/**
 * What a chat costs to keep is decided at write time, because a run writes as it goes and a session
 * is never rewritten afterwards. These tests pin the two things stored messages must satisfy: the
 * turns accumulate instead of replacing each other, and the thinking and the tool output — which
 * arrive at tens of kilobytes per step — are stored in the readable form, not in full.
 */
test("сообщения дописываются, а размышление и вывод инструмента ограничиваются при записи", async () => {
  const userId = "messages-test-" + randomUUID();
  const project = await createProject("Проверка записи", undefined, userId);
  const conversation = await createConversation(project.id, "Сессия");
  try {
    const receipt = await appendConversationMessages(conversation.id, [
      { role: "user", content: "задача" },
      { role: "assistant", content: "отвечаю", reasoning: "т".repeat(20000) },
      { role: "tool", content: "x".repeat(20000), tool_call_id: "c1" },
    ]);
    assert.equal(receipt.appended, 3);
    assert.equal(receipt.projectId, project.id);

    const second = await appendConversationMessages(conversation.id, [{ role: "user", content: "ещё задача" }]);
    assert.equal(second.appended, 1);

    const stored = await getConversation(conversation.id);
    assert.equal(stored?.messages.length, 4, "ходы дописываются к сессии, а не заменяют её");
    assert.equal(stored?.messages[0].content, "задача");
    assert.equal(stored?.messages[3].content, "ещё задача");
    assert.equal(stored?.messageTimes?.length, 4, "у каждого сообщения есть время для привязки чекпоинта");
    assert.ok(Date.parse(stored?.messageTimes?.[1] ?? "") >= Date.parse(stored?.messageTimes?.[0] ?? ""), "время идёт по порядку сообщений");

    const assistant = stored?.messages[1];
    const reasoning = assistant?.role === "assistant" ? assistant.reasoning ?? "" : "";
    assert.ok(reasoning.length < 16100, "размышление записано в ограниченном виде: " + reasoning.length);
    assert.match(reasoning, /размышление обрезано при сохранении/);

    const tool = stored?.messages[2];
    assert.ok((tool?.content.length ?? 0) < 16100, "вывод инструмента записан в ограниченном виде: " + (tool?.content.length ?? 0));
    assert.match(tool?.content ?? "", /вывод обрезан при сохранении/);
  } finally {
    await deleteProject(project.id, userId);
  }
});

test("структурное дерево размышлений сохраняется и обрезается по бюджету", async () => {
  const userId = "messages-test-" + randomUUID();
  const project = await createProject("Дерево размышлений", undefined, userId);
  const conversation = await createConversation(project.id, "Сессия");
  const startedAt = "2026-11-04T10:00:00.000Z";
  const root: ReasoningBlock = {
    id: "block-root", runId: "run-1", kind: "step", title: "Шаг 1 · чтение файла",
    label: "чтение файла", repeats: 2,
    text: "сначала посмотрю файл", step: 1, status: "done", startedAt,
  };
  const child: ReasoningBlock = {
    id: "block-child", runId: "run-1", parentId: root.id, kind: "subagent", title: "Проверяю гипотезу",
    text: "т".repeat(20000), step: 2, status: "done", startedAt,
  };
  try {
    await appendConversationMessages(conversation.id, [
      { role: "assistant", content: "ответ", reasoning: "сначала посмотрю файл", reasoningBlocks: [root, child] },
    ]);
    const stored = await getConversation(conversation.id);
    const assistant = stored?.messages[0];
    const blocks = assistant?.role === "assistant" ? assistant.reasoningBlocks ?? [] : [];
    assert.equal(blocks.length, 2, "оба узла дерева дошли до истории");
    assert.equal(blocks[0]?.title, "Шаг 1 · чтение файла");
    assert.equal(blocks[0]?.label, "чтение файла");
    assert.equal(blocks[0]?.repeats, 2);
    assert.equal(blocks[1]?.parentId, "block-root");
    assert.equal(blocks[1]?.kind, "subagent");
    assert.ok((blocks[1]?.text.length ?? 0) < 16100, "длинный узел обрезан: " + (blocks[1]?.text.length ?? 0));
    assert.match(blocks[1]?.text ?? "", /размышление обрезано при сохранении/);
  } finally {
    await deleteProject(project.id, userId);
  }
});

test("короткое размышление сохраняется целиком", async () => {
  const userId = "messages-test-" + randomUUID();
  const project = await createProject("Короткое размышление", undefined, userId);
  const conversation = await createConversation(project.id, "Сессия");
  try {
    await appendConversationMessages(conversation.id, [
      { role: "assistant", content: "ответ", reasoning: "посмотрю структуру проекта" },
    ]);
    const stored = await getConversation(conversation.id);
    const assistant = stored?.messages[0];
    assert.equal(assistant?.role === "assistant" ? assistant.reasoning : "", "посмотрю структуру проекта");
  } finally {
    await deleteProject(project.id, userId);
  }
});

test("длинный чат читается окнами: хвост, более ранние сообщения по before и вся история без limit", async () => {
  const userId = "history-test-" + randomUUID();
  const project = await createProject("История", undefined, userId);
  const conversation = await createConversation(project.id, "Сессия");
  try {
    await appendConversationMessages(conversation.id, [
      { role: "user", content: "1" },
      { role: "assistant", content: "2" },
      { role: "user", content: "3" },
      { role: "assistant", content: "4" },
      { role: "user", content: "5" },
    ]);
    const header = await conversationHeader(conversation.id);
    assert.equal(header?.projectId, project.id);

    const tail = await loadConversationHistory(conversation.id, { limit: 2 });
    assert.deepEqual(tail?.messages.map(message => message.content), ["4", "5"]);
    assert.equal(tail?.totalMessages, 5);
    assert.equal(tail?.start, 3);
    assert.equal(tail?.hasMore, true);
    assert.equal(tail?.messageTimes?.length, 2, "время окна выровнено с его сообщениями");

    const middle = await loadConversationHistory(conversation.id, { limit: 2, before: 3 });
    assert.deepEqual(middle?.messages.map(message => message.content), ["2", "3"]);
    assert.equal(middle?.start, 1);
    assert.equal(middle?.hasMore, true);

    const first = await loadConversationHistory(conversation.id, { limit: 2, before: 1 });
    assert.deepEqual(first?.messages.map(message => message.content), ["1"]);
    assert.equal(first?.start, 0);
    assert.equal(first?.hasMore, false);

    const full = await loadConversationHistory(conversation.id);
    assert.equal(full?.messages.length, 5, "без limit маршрут отдаёт всю сессию");
    assert.equal(full?.hasMore, false);
    assert.equal(await conversationHeader("нет-такой-" + randomUUID()), null);
  } finally {
    await deleteProject(project.id, userId);
  }
});

test("дописать сообщение в несуществующую сессию — ошибка, а не новая сессия", async () => {
  await assert.rejects(
    () => appendConversationMessages("нет-такой-сессии-" + randomUUID(), [{ role: "user", content: "привет" }]),
    /Сессия не найдена/,
  );
});
