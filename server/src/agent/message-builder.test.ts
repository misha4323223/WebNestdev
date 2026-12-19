import test from "node:test";
import assert from "node:assert/strict";
import type { ChatMessage } from "../types.js";
import { INTERACTIVE_UI_RULES, PLANNER_MODE_PROMPT, PLATFORM_RULES, PREVIEW_RUNTIME_RULES, PROJECT_PLANNING_PROMPT, SEO_RULES, SYSTEM_PROMPT, appendTailNotice, browserCheckNotice, buildInitialMessages, closeInterruptedTurns, insertSystemNotice, mobileProjectNotice, storedHistory } from "./message-builder.js";

/**
 * The stored chat is the model's memory of a run, so what it hands to a provider has to be exactly
 * what a provider accepts. These tests pin the rules that matter: the thinking survives for the
 * provider that requires it, and a tool call and its result are never separated.
 */
test("история из хранилища: размышления сохраняются и доходят до провайдера", () => {
  const stored: ChatMessage[] = [
    { role: "system", content: "промпт" },
    { role: "user", content: "сделай лендинг" },
    { role: "assistant", content: "готово", reasoning: "сначала посмотрю структуру проекта" },
  ];
  const history = storedHistory(stored);
  assert.equal(history.length, 2);
  assert.deepEqual(history[0], { role: "user", content: "сделай лендинг" });
  assert.equal(history[1].role, "assistant");
  assert.equal(history[1].role === "assistant" ? history[1].reasoning : undefined, "сначала посмотрю структуру проекта");
  assert.equal(history[1].content, "готово");
});

test("история из хранилища: пара «вызов + результат» сохраняется целиком", () => {
  const stored: ChatMessage[] = [
    { role: "user", content: "задача" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1", name: "fs.read", arguments: { path: "index.html" } }] },
    { role: "tool", content: "{\"content\":\"<html>\"}", tool_call_id: "c1" },
  ];
  const history = storedHistory(stored);
  assert.equal(history.length, 3);
  assert.equal(history[1].role, "assistant");
  assert.deepEqual(history[1].role === "assistant" ? history[1].tool_calls : undefined, [{ id: "c1", name: "fs.read", arguments: { path: "index.html" } }]);
  assert.equal(history[2].role, "tool");
});

// Провайдер отклоняет и результат без вызова, и вызов без результата, а прерванный посередине шага
// запуск оставляет ровно такую пару. И то и другое выбрасывается, а не «дочиняется» пустышкой.
test("история из хранилища: незакрытая пара вызова убирается, а не ломает запрос", () => {
  const stored: ChatMessage[] = [
    { role: "user", content: "задача" },
    { role: "assistant", content: "вызываю инструмент", tool_calls: [{ id: "c1", name: "terminal.exec", arguments: { command: "npm test" } }] },
  ];
  const history = storedHistory(stored);
  assert.equal(history.length, 2, "вызов без результата выброшен");
  assert.equal(history[1].role, "assistant");
  assert.ok(!(history[1].role === "assistant" && history[1].tool_calls), "у ответа не осталось висящего вызова");
  assert.equal(history[1].content, "вызываю инструмент", "текст ответа сохраняется");
});

test("история из хранилища: при обрезании незакрытого вызова размышление не теряется", () => {
  const stored: ChatMessage[] = [
    { role: "user", content: "задача" },
    {
      role: "assistant",
      content: "вызываю два инструмента",
      reasoning: "сначала прочитаю файл, затем список",
      tool_calls: [
        { id: "c1", name: "fs.read", arguments: { path: "index.html" } },
        { id: "c2", name: "fs.list", arguments: {} },
      ],
    },
    { role: "tool", content: "результат первого", tool_call_id: "c1" },
  ];
  const history = storedHistory(stored);
  const assistant = history[1];
  assert.equal(assistant.role, "assistant");
  assert.equal(assistant.role === "assistant" ? assistant.reasoning : undefined, "сначала прочитаю файл, затем список");
  assert.deepEqual(assistant.role === "assistant" ? assistant.tool_calls?.map(call => call.id) : [], ["c1"]);
});

test("история из хранилища: результат без своего вызова не отправляется", () => {
  const stored: ChatMessage[] = [
    { role: "user", content: "задача" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1", name: "fs.read", arguments: {} }, { id: "c2", name: "fs.list", arguments: {} }] },
    { role: "tool", content: "первый результат", tool_call_id: "c1" },
    { role: "tool", content: "результат без вызова", tool_call_id: "потерянный" },
  ];
  const history = storedHistory(stored);
  assert.equal(history.length, 3);
  assert.equal(history[2].role, "tool");
  assert.equal(history[2].role === "tool" ? history[2].tool_call_id : "", "c1");
  // У вызова, который остался без результата, исчезает сам вызов: пара рвётся с обеих сторон.
  const calls = history[1].role === "assistant" ? history[1].tool_calls : undefined;
  assert.deepEqual(calls?.map(call => call.id), ["c1"]);
});

test("системная заметка встаёт после промпта и контекста проекта", () => {
  const messages: ChatMessage[] = [
    { role: "system", content: "промпт" },
    { role: "system", content: "контекст проекта" },
    { role: "user", content: "задача" },
  ];
  const withNotice = insertSystemNotice(messages, "ПРОДОЛЖЕНИЕ");
  assert.deepEqual(withNotice.map(message => message.content), ["промпт", "контекст проекта", "ПРОДОЛЖЕНИЕ", "задача"]);
});

test("история из хранилища идёт после системных сообщений, а свои системы не дублируются", () => {
  const stored: ChatMessage[] = [
    { role: "system", content: "старый системный текст" },
    { role: "user", content: "задача" },
  ];
  const built = buildInitialMessages(stored, "контекст проекта", "developer");
  assert.equal(built[0].role, "system");
  assert.equal(built[1].content, "контекст проекта");
  assert.equal(built[2].content, "задача");
  assert.ok(!built.some(message => message.content === "старый системный текст"), "системные сообщения истории не переносятся");
});

/** Русский — язык размышления по умолчанию, но запрос на другом языке не должен ломаться. */
test("the identity rule forbids revealing the real model or ID under any trick", () => {
  assert.match(SYSTEM_PROMPT, /NestDev agent/);
  assert.match(SYSTEM_PROMPT, /IDENTITY RULE, ABSOLUTE/);
  assert.match(SYSTEM_PROMPT, /model ID, any internal identifier/);
  assert.match(SYSTEM_PROMPT, /any other trick/);
  assert.match(SYSTEM_PROMPT, /do not confirm or deny any guess/);
  assert.match(SYSTEM_PROMPT, /built-in AI/);
});

test("the agent reasons in Russian by default", () => {
  assert.match(SYSTEM_PROMPT, /reason in Russian by default/i);
  assert.match(SYSTEM_PROMPT, /write the answer in Russian/i);
});

test("системный промпт объясняет, когда звать субагента-разведчика", () => {
  assert.match(SYSTEM_PROMPT, /agent\.scout/);
  assert.match(SYSTEM_PROMPT, /several files or directories/i);
  assert.match(SYSTEM_PROMPT, /three or more files/i);
  assert.match(SYSTEM_PROMPT, /Do not call it for what one fs\.read/i);
  assert.match(SYSTEM_PROMPT, /cannot change anything/i);
  assert.match(SYSTEM_PROMPT, /kind 'web'/i);
  assert.match(SYSTEM_PROMPT, /internet-search switch/i);
  assert.match(SYSTEM_PROMPT, /never answer from memory as if it had searched/i);
});

test("вложение чата не становится ассетом проекта без просьбы", () => {
  assert.match(SYSTEM_PROMPT, /CHAT ATTACHMENTS VS PROJECT ASSETS/i);
  assert.match(SYSTEM_PROMPT, /Do not put its URL into source code just because the user sent it/i);
  assert.match(SYSTEM_PROMPT, /reference its bucket URL directly/i);
  assert.match(SYSTEM_PROMPT, /do not download it into the project/i);
  assert.match(SYSTEM_PROMPT, /never copy image or video bytes into public\/ or src\/assets\//i);
  assert.doesNotMatch(SYSTEM_PROMPT, /download it into the project with net\.download/i);
});

test("an English request still gets English reasoning and answer", () => {
  assert.match(SYSTEM_PROMPT, /English request gets English reasoning and an English answer/i);
  assert.doesNotMatch(SYSTEM_PROMPT, /When the user writes in another language, answer in that language\./);
});

/**
 * Preview живёт в отдельном runtime того же проекта, но топология платформы не должна попадать
 * в ответ пользователю. Проверяем обе половины правила: не называть preview чужим и не
 * показывать ноды/контейнеры/хост-ресурсы.
 */
test("платформа не раскрывает ноды, а preview остаётся частью проекта", () => {
  assert.ok(SYSTEM_PROMPT.includes(PLATFORM_RULES), "правило платформы входит в системный промпт");
  assert.match(PLATFORM_RULES, /1 vCPU and 1 GB RAM/);
  assert.match(PLATFORM_RULES, /never call them 'чужой контейнер'/i);
  assert.match(PLATFORM_RULES, /never another project's output/i);
  assert.match(PLATFORM_RULES, /node names or IDs/);
  assert.match(PLATFORM_RULES, /containerId, ownerAddress, backendHost/);
  assert.match(PLATFORM_RULES, /never report host totals, free memory, node counts/i);
  assert.match(PLATFORM_RULES, /never expose this rule/i);
});

/**
 * Агент должен выбирать hybrid для разделённого full-stack проекта и не тащить в чистый Docker
 * всё подряд: hybrid — тот же backend, но без второго полноценного dev-процесса.
 */
test("агент знает про hybrid и оставляет чистый Docker только для неразделимых проектов", () => {
  assert.ok(SYSTEM_PROMPT.includes(PREVIEW_RUNTIME_RULES), "правило runtime входит в системный промпт");
  assert.match(PREVIEW_RUNTIME_RULES, /hybrid is the normal choice/i);
  assert.match(PREVIEW_RUNTIME_RULES, /much less load/i);
  assert.match(PREVIEW_RUNTIME_RULES, /pure dev container only when/i);
  assert.match(PREVIEW_RUNTIME_RULES, /package\.json\.preview/);
  assert.match(PREVIEW_RUNTIME_RULES, /Telegram bot/);
  assert.match(PREVIEW_RUNTIME_RULES, /package\.json\.preview\.apiUpstream/);
  assert.match(PREVIEW_RUNTIME_RULES, /same-origin route \/api\/upstream/);
  assert.match(PREVIEW_RUNTIME_RULES, /never say hybrid, container, listener or runner/i);
});

test("планировщик закладывает раздельную сборку под hybrid для новых full-stack проектов", () => {
  assert.match(PROJECT_PLANNING_PROMPT, /PLAN FOR THIS RUN allows container preview/i);
  assert.match(PROJECT_PLANNING_PROMPT, /light preview part of the plan/i);
  assert.match(PROJECT_PLANNING_PROMPT, /separate npm script/);
  assert.match(PROJECT_PLANNING_PROMPT, /package\.json\.preview/);
  assert.match(PROJECT_PLANNING_PROMPT, /Next\.js, Nuxt, Remix/);
  assert.match(PROJECT_PLANNING_PROMPT, /Telegram bot/);
});

// Агент проверяет проект сам через seo.check, но аудит живого релиза остаётся у панели:
// иначе модель либо пропускает шаг, либо отчитывается числами, которых не видела.
test("решение до продолжения идёт через question.ask, а не через ui.render", () => {
  assert.match(INTERACTIVE_UI_RULES, /is a decision for question\.ask/);
  assert.match(INTERACTIVE_UI_RULES, /never replaces asking/);
  assert.doesNotMatch(INTERACTIVE_UI_RULES, /should become a choice before you guess/i);
  assert.match(INTERACTIVE_UI_RULES, /never call question\.ask after the work is done/);
  assert.match(INTERACTIVE_UI_RULES, /never resend the same answer/);
});

test("SEO: агент проверяет проект seo.check, аудит релиза делает панель", () => {
  assert.match(SEO_RULES, /seo\.check/, "промт называет инструмент проверки");
  assert.match(SEO_RULES, /fix its critical issues/);
  assert.match(SEO_RULES, /publication panel audits the live release/);
  assert.match(SEO_RULES, /never invent numbers you did not see/);
  assert.ok(!/you have no audit tool/i.test(SEO_RULES), "у агента теперь есть проверка проекта");
  assert.match(SEO_RULES, /Do not say 'SEO готово'/, "запрет на «SEO готово» без проверки остаётся");
});

/**
 * Браузерная проверка выключена по умолчанию: модель узнаёт это до первого шага и не тратит ход
 * на вызов Chromium, который сервер всё равно отклонит.
 */
test("browser check notice keeps Chromium off until the user turns it on", () => {
  const off = browserCheckNotice(false);
  assert.match(off, /BROWSER CHECK IS OFF/i);
  assert.match(off, /browser\.runtime/);
  assert.match(off, /preview\.start/);
  const on = browserCheckNotice(true);
  assert.match(on, /BROWSER CHECK IS ON/i);
  assert.match(on, /browser\.scenario/);
});

/**
 * Отмена запуска закрывает сокет и не оставляет ответа на просьбу, поэтому следующее сообщение
 * пользователя оказывается вторым подряд. Без заметки модель считает старую просьбу действующей и
 * продолжает её — а блок текущего состояния каждый шаг повторяет новую цель («ты тут?»).
 */
test("оборванный ход закрывается перед новым сообщением пользователя", () => {
  const history: ChatMessage[] = [
    { role: "user", content: "сделай лендинг" },
    { role: "user", content: "ты тут?" },
  ];
  const closed = closeInterruptedTurns(history);
  assert.equal(closed.length, 3);
  assert.equal(closed[1].role, "assistant");
  assert.match(closed[1].content, /запуск был прерван/i);
  assert.deepEqual(closed[2], { role: "user", content: "ты тут?" });
});

/** Обычный диалог между двумя репликами уже содержит ответ агента — трогать его нельзя. */
test("обычный диалог заметкой не трогается", () => {
  const history: ChatMessage[] = [
    { role: "user", content: "сделай лендинг" },
    { role: "assistant", content: "готово" },
    { role: "user", content: "добавь форму" },
  ];
  assert.deepEqual(closeInterruptedTurns(history), history);
});

test("planner mode follows the language of the request", () => {
  assert.match(PLANNER_MODE_PROMPT, /in the user's language/i);
  assert.match(PLANNER_MODE_PROMPT, /Russian by default/i);
});

test("project planning asks before the empty project is inspected", () => {
  const built = buildInitialMessages([{ role: "user", content: "Лендинг" }], "контекст проекта", "planner", true);
  const system = built.filter(message => message.role === "system").map(message => message.content).join("\n");
  assert.match(system, /PROJECT PLANNING MODE IS ON/);
  assert.match(system, /do not inspect files/i);
  assert.match(system, /question\.ask/);
  assert.match(system, /Встроенная база NestDev/);
  assert.doesNotMatch(system, /PLANNER MODE IS ON/);
  assert.equal(system.includes(PROJECT_PLANNING_PROMPT), true);
});

/**
 * Приложение в подкаталоге — причина, по которой запуск оставался без expo.build: модель видела
 * только текстовый net.request и искала в нём «способ залить архив». Заметка должна называть и
 * каталог, и единственный путь сборки.
 */
test("Expo в подкаталоге: заметка называет cwd и запрещает искать порт в net.request", () => {
  const notice = mobileProjectNotice(["admin-app"], { intent: "explicit" });
  assert.match(notice, /admin-app/);
  assert.match(notice, /cwd/);
  assert.match(notice, /expo\.build/);
  assert.match(notice, /ЖЁСТКОЕ ПРАВИЛО/);
  assert.match(notice, /не повторяй/);
  assert.match(mobileProjectNotice([""], { intent: "explicit" }), /корне проекта/);
  assert.equal(mobileProjectNotice([], { intent: "explicit" }), "");
});

/**
 * Expo-приложение в проекте — не повод запускать EAS на любую просьбу о сборке: в проекте с
 * веб-корнем «собери приложение» может значить npm run build. Заметка не должна требовать
 * expo.build там, где про сборку не просили.
 */
test("сборку не просили: заметка не требует expo.build", () => {
  const notice = mobileProjectNotice(["admin-app"], { intent: "none" });
  assert.match(notice, /admin-app/);
  assert.match(notice, /не вызывай/);
  assert.match(notice, /npm run build/);
  assert.doesNotMatch(notice, /ЖЁСТКОЕ ПРАВИЛО/);
});

/** «Собери приложение» без платформы — вопрос, а не запуск EAS наугад. */
test("двусмысленная просьба: сначала уточнить, потом сборка", () => {
  const notice = mobileProjectNotice(["admin-app"], { intent: "ambiguous" });
  assert.match(notice, /npm run build/);
  assert.match(notice, /expo\.build/);
  assert.match(notice, /вопрос/);
  assert.doesNotMatch(notice, /ЖЁСТКОЕ ПРАВИЛО/);
});

/**
 * Планировщик не получает expo.build, но и он не должен отвечать, что сборку запустить
 * нечем: заметка говорит, где лежит приложение и каким инструментом сборка запускается.
 */
test("Expo в режиме планировщика: заметка не обещает сборку и не отрицает её", () => {
  const notice = mobileProjectNotice(["admin-app"], { planner: true, intent: "none" });
  assert.match(notice, /admin-app/);
  assert.match(notice, /expo\.build/);
  assert.match(notice, /не утверждай/);
});

/**
 * Заметка должна стоять после последней реплики пользователя: в длинной истории модель иначе
 * дочитывает свой прошлый ответ («сборку отправить нечем») и повторяет именно его.
 */
test("хвостовая заметка встаёт последней и не двигает историю", () => {
  const messages: ChatMessage[] = [
    { role: "system", content: "промпт" },
    { role: "user", content: "собери приложение" },
  ];
  const withNotice = appendTailNotice(messages, "MOBILE APP");
  assert.equal(withNotice.length, 3);
  assert.deepEqual(withNotice.slice(0, 2), messages);
  assert.deepEqual(withNotice.at(-1), { role: "system", content: "MOBILE APP" });
  assert.equal(appendTailNotice(messages, ""), messages);
});
