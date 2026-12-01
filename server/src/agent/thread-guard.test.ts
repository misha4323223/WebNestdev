import assert from "node:assert/strict";
import test from "node:test";
import { objectivePresent, threadGuardNotice } from "./thread-guard.js";
import type { ChatMessage } from "../types.js";

const objective = "Починить оплату через Robokassa и не менять дизайн";
const message = (content: string, role: "system" | "user" = "system"): ChatMessage => ({ role, content });

test("цель на месте — заметка не добавляется", () => {
  const messages = [message("Правила агента"), message("Цель: " + objective)];
  assert.equal(objectivePresent(objective, messages), true);
  assert.equal(threadGuardNotice(objective, messages), null);
});

test("цель потеряна — заметка возвращает её дословно", () => {
  const notice = threadGuardNotice(objective, [message("Правила агента"), message("последняя реплика", "user")]);
  assert.ok(notice);
  assert.ok(notice?.startsWith("[НИТЬ ЗАДАЧИ]"));
  assert.ok(notice?.includes(objective));
});

test("сравнение не зависит от переносов и двойных пробелов", () => {
  const messages = [message("Цель:  Починить оплату\nчерез Robokassa   и не менять дизайн")];
  assert.equal(threadGuardNotice(objective, messages), null);
});

test("пустая цель не даёт ложной заметки", () => {
  assert.equal(threadGuardNotice("   ", [message("что угодно")]), null);
});

test("заметка детерминирована и не повторяется при следующей проверке", () => {
  const messages = [message("Правила агента")];
  const first = threadGuardNotice(objective, messages);
  const second = threadGuardNotice(objective, messages);
  assert.equal(first, second);
  assert.equal(threadGuardNotice(objective, [...messages, { role: "system", content: first ?? "" }]), null);
});
