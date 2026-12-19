import test from "node:test";
import assert from "node:assert/strict";
import { DEPLOYMENT_RULES, SELF_CHECK_RULES, SEO_RULES, SYSTEM_PROMPT, VERIFICATION_STOP_RULES } from "./message-builder.js";
import { MOBILE_TOOL_RULES } from "./expo-tool-rules.js";
import { systemPromptFor } from "./prompt-assembly.js";
import { ENGINEERING_RULES } from "./engineering-rules.js";
import { selectToolNames } from "./tool-catalog.js";

test("промт начинается с текущей даты в UTC", () => {
  const prompt = systemPromptFor(["fs.read"], "", new Date("2026-12-14T08:05:00Z"));
  assert.match(prompt, /^TODAY IS 2026-12-14 \(Monday\) UTC\./);
  assert.ok(!/\d{2}:\d{2}/.test(prompt.slice(0, 80)), "в строке даты нет часов: иначе кэш ломается каждую минуту");
  assert.match(prompt, /Never guess the date from memory\./);
  assert.equal(
    systemPromptFor(["fs.read"], "", new Date("2026-12-14T08:05:00Z")),
    systemPromptFor(["fs.read"], "", new Date("2026-12-14T21:59:00Z")),
    "в течение суток промпт одинаковый",
  );
});

test("без групп промт не требует их инструментов", () => {
  const prompt = systemPromptFor(selectToolNames({ mode: "developer", task: "поправь кнопку" }));
  assert.ok(!prompt.includes("deploy.status"), "без deploy.* нет требования звать deploy.status");
  assert.ok(!prompt.includes("expo.build"), "без expo.* нет требования звать expo.build");
  assert.ok(!prompt.includes(DEPLOYMENT_RULES));
  assert.ok(!prompt.includes(MOBILE_TOOL_RULES));
  assert.ok(!prompt.includes("FINAL SCREENSHOT IN CHAT"), "без Chromium нет правила о финальном кадре");
  assert.match(prompt, /publication panel/, "правило публикации не зависит от каталога");
});

test("правило выхода из проверки приходит только с verification.waive", () => {
  // Планировщик инструмента не получает: правило про отказ от проверки ему только мешает.
  assert.match(systemPromptFor(["fs.read", "verification.waive"]), /VERIFICATION HAS TWO LEGAL EXITS/);
  assert.ok(systemPromptFor(["fs.read"]).includes(SELF_CHECK_RULES), "правило самопроверки есть в каждом запуске");
  assert.match(SELF_CHECK_RULES, /YOU RUN THE CHECKS YOURSELF/);
  assert.ok(!systemPromptFor(["fs.read"]).includes(VERIFICATION_STOP_RULES));
  assert.ok(SYSTEM_PROMPT.includes(VERIFICATION_STOP_RULES));
});

test("финальный ответ пишется один раз и только после всех проверок", () => {
  assert.match(SELF_CHECK_RULES, /ONE FINAL ANSWER, AFTER EVERYTHING IS CHECKED/);
  assert.match(SELF_CHECK_RULES, /a step with no tool calls is your final answer/);
  assert.match(SELF_CHECK_RULES, /a second answer in the chat is a defect/);
  assert.match(SELF_CHECK_RULES, /never call question\.ask after the work is done/);
  assert.ok(systemPromptFor(["fs.read", "fs.edit", "terminal.exec"]).includes(SELF_CHECK_RULES));
});

test("браузерная проверка включает правило финального скриншота", () => {
  const names = selectToolNames({ mode: "developer", task: "проверь клик", browserCheck: true });
  assert.ok(names.includes("browser.screenshot"));
  assert.match(systemPromptFor(names), /FINAL SCREENSHOT IN CHAT/);
});

test("незавершённый план деплоя включает и инструменты, и их правила", () => {
  const names = selectToolNames({ mode: "developer", task: "продолжай", deployPlanActive: true });
  const prompt = systemPromptFor(names);
  assert.ok(names.includes("deploy.status"));
  assert.ok(prompt.includes(DEPLOYMENT_RULES));
  assert.match(prompt, /deploy\.status/);
  assert.ok(!prompt.includes("expo.build"));
});

test("мобильная группа включает только свои правила", () => {
  const prompt = systemPromptFor(["fs.read", "expo.status", "expo.build"]);
  assert.ok(prompt.includes(MOBILE_TOOL_RULES));
  assert.match(prompt, /expo\.build/);
  assert.ok(!prompt.includes(DEPLOYMENT_RULES));
});

test("инженерные правила есть в каждом запуске, SEO — только с публичными страницами", () => {
  const developer = systemPromptFor(["fs.read", "fs.edit", "terminal.exec"]);
  assert.ok(developer.includes(ENGINEERING_RULES), "дисциплина нужна всегда");
  assert.ok(!developer.includes(SEO_RULES), "на правке кнопки SEO-блок не нужен");
  assert.ok(systemPromptFor(["fs.read"], "сделай лендинг для студии").includes(SEO_RULES), "задача про публичные страницы возвращает блок");
  assert.ok(!systemPromptFor(["fs.read"], "поправь кнопку в кабинете").includes(SEO_RULES), "внутренняя правка — без SEO");
  assert.ok(systemPromptFor(["fs.read", "deploy.status"], "продолжай").includes(SEO_RULES), "деплой публичного сайта его тоже требует");
  assert.match(systemPromptFor(["fs.read"]), /HOW A SENIOR ENGINEER WORKS/);
});

test("AGENT_PROMPT_SLIM=0 возвращает SEO-блок без выкатки", () => {
  const previous = process.env.AGENT_PROMPT_SLIM;
  process.env.AGENT_PROMPT_SLIM = "0";
  try {
    assert.ok(systemPromptFor(["fs.read"]).includes(SEO_RULES));
  } finally {
    if (previous === undefined) delete process.env.AGENT_PROMPT_SLIM;
    else process.env.AGENT_PROMPT_SLIM = previous;
  }
});

test("SYSTEM_PROMPT остаётся полным для тестов и совместимости", () => {
  assert.ok(SYSTEM_PROMPT.includes(DEPLOYMENT_RULES));
  assert.ok(SYSTEM_PROMPT.includes(MOBILE_TOOL_RULES));
  assert.match(SYSTEM_PROMPT, /publication panel/);
});
