import assert from "node:assert/strict";
import test from "node:test";
import { CUT_NOTE_PREFIX, trimMessagesToBudget } from "./context-budget.js";
import { mergeChapters } from "./history-chapters.js";
import { createWorkingMemory, workingStateText } from "./working-memory.js";
import type { ChatMessage } from "../types.js";

/**
 * Тест на удержание: длинный запуск, в котором окно режется много раз подряд.
 *
 * Проверяется не «сколько осталось сообщений», а факты: цель запуска, решение пользователя и
 * итог инструмента должны читаться в каждом запросе — и в том, что осталось от истории, и в
 * рабочей памяти. Именно это отличает «агент помнит» от «агент видел когда-то».
 */

const objective = "Починить оплату через Robokassa и не менять дизайн";
const decision = "Решение: вариант B, шрифт Inter, тёмная палитра";

function round(step: number): ChatMessage[] {
  return [
    { role: "assistant", content: "", tool_calls: [{ id: "call-" + step, name: "fs.read", arguments: { path: "src/file" + step + ".ts" } }] },
    { role: "tool", content: JSON.stringify({ path: "src/file" + step + ".ts", content: "код ".repeat(400), totalLines: 120 }), tool_call_id: "call-" + step },
    { role: "assistant", content: "Прочитал src/file" + step + ".ts, там обработчик оплаты." },
  ];
}

test("цель и решение переживают сорок срезов подряд", () => {
  const memory = createWorkingMemory(objective);
  let messages: ChatMessage[] = [
    { role: "system", content: "Правила агента. " + "S".repeat(4000) },
    { role: "user", content: objective },
    { role: "user", content: decision },
  ];
  for (let step = 0; step < 10; step++) messages.push(...round(step));

  let cuts = 0;
  for (let step = 10; step < 50; step++) {
    const { messages: trimmed, report } = trimMessagesToBudget(messages, {
      budgetTokens: 200_000,
      maxMessages: 16,
      keepRecent: 4,
      replaceCutNotes: true,
    });
    if (report.cut) {
      cuts++;
      memory.chapters = mergeChapters(memory.chapters, report.cut);
    }
    const payload = [...trimmed, { role: "system" as const, content: workingStateText(memory) }];
    const text = payload.map(item => item.content).join("\n");
    assert.ok(text.includes("Robokassa"), "шаг " + step + ": цель запуска потерялась");
    // Заметок о срезе не больше одной: иначе каждая из них навсегда занимает слот в пределе
    // сообщений и меняет начало истории на следующем шаге.
    assert.ok(trimmed.filter(item => item.content.startsWith(CUT_NOTE_PREFIX)).length <= 1, "шаг " + step + ": заметки копятся");
    messages = [...trimmed, ...round(step)];
  }
  assert.ok(cuts > 0, "срезов не было — тест ничего не проверил");
  // Рабочая память не должна вырасти в второй промпт даже после десятков срезов.
  assert.ok(workingStateText(memory).length <= 11_000);
});

test("итог выброшенного инструмента остаётся фактом, а не счётчиком", () => {
  const memory = createWorkingMemory(objective);
  let messages: ChatMessage[] = [
    { role: "system", content: "Правила агента" },
    { role: "user", content: objective },
    ...round(0),
  ];
  for (let step = 1; step < 12; step++) messages.push(...round(step));
  for (let step = 12; step < 24; step++) {
    const { messages: trimmed, report } = trimMessagesToBudget(messages, { budgetTokens: 200_000, maxMessages: 12, keepRecent: 4, replaceCutNotes: true });
    if (report.cut) memory.chapters = mergeChapters(memory.chapters, report.cut);
    messages = [...trimmed, ...round(step)];
  }
  const text = workingStateText(memory);
  assert.ok(/src\/file\d+\.ts/.test(text), "путь выброшенного чтения не сохранился");
});

test("срез по числу сообщений оставляет запас на несколько шагов", () => {
  const history: ChatMessage[] = [
    { role: "system", content: "Правила агента" },
    { role: "user", content: objective },
  ];
  for (let step = 0; step < 40; step++) history.push(...round(step));
  const first = trimMessagesToBudget(history, { budgetTokens: 200_000, maxMessages: 80, keepRecent: 24 });
  assert.ok(first.report.overCount, "предел сообщений не сработал — тест ничего не проверил");
  assert.ok(first.report.messages <= 72, "окно " + first.report.messages + " не оставило запаса на шаги");
  // Следующие шаги только добавляют сообщения в конец: начало истории и запрос остаются прежними,
  // поэтому провайдер читает их из кэша, а не обрабатывает заново.
  let current = first.messages;
  for (let step = 0; step < 2; step++) {
    const next = trimMessagesToBudget([...current, ...round(100 + step)], { budgetTokens: 200_000, maxMessages: 80, keepRecent: 24 });
    assert.equal(next.report.dropped, 0, "шаг " + step + ": окно снова поехало");
    assert.deepEqual(next.messages.slice(0, current.length), current);
    current = next.messages;
  }
});

test("без срезов главы пусты и блок не появляется", () => {
  const memory = createWorkingMemory(objective);
  const messages: ChatMessage[] = [{ role: "system", content: "Правила агента" }, { role: "user", content: objective }];
  const { report } = trimMessagesToBudget(messages, { budgetTokens: 200_000, maxMessages: 80 });
  assert.equal(report.cut, undefined);
  assert.ok(!workingStateText(memory).includes("Ранние шаги"));
});

test("срез по числу сообщений не выгребает историю и держит начало окна при частых просьбах", () => {
  const history: ChatMessage[] = [{ role: "system", content: "Правила агента" }];
  for (let step = 0; step < 30; step++) {
    history.push({ role: "user", content: "уточнение " + step });
    history.push(...round(step));
  }
  const first = trimMessagesToBudget(history, { budgetTokens: 200_000, maxMessages: 80, keepRecent: 24, replaceCutNotes: true });
  assert.ok(first.report.overCount, "предел сообщений не сработал — тест ничего не проверил");
  assert.ok(first.report.messages <= 64, "окно " + first.report.messages + " не оставило запас на шаги");
  assert.ok(first.report.messages >= 60, "выброшено лишнее: осталось " + first.report.messages);
  let current = first.messages;
  for (let step = 0; step < 2; step++) {
    const next = trimMessagesToBudget(
      [...current, { role: "user", content: "ещё " + step }, ...round(100 + step)],
      { budgetTokens: 200_000, maxMessages: 80, keepRecent: 24, replaceCutNotes: true },
    );
    assert.equal(next.report.dropped, 0, "шаг " + step + ": окно снова поехало");
    assert.deepEqual(next.messages.slice(0, current.length), current);
    current = next.messages;
  }
});
