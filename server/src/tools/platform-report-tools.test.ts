import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ToolContext } from "../types.js";

/**
 * Инструмент platform.report: схема, запись в канал, дедупликация, правило в промпте и
 * доступность в каталогах разработчика и планировщика.
 */
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "platform-report-tool-"));

await import("./platform-report-tools.js");
const { getTool } = await import("../tool-registry.js");
const { getPlatformError, listPlatformErrors } = await import("../platform-errors/store.js");
const { selectToolNames } = await import("../agent/tool-catalog.js");
const { systemPromptFor } = await import("../agent/prompt-assembly.js");
const { PLATFORM_ERROR_RULES } = await import("../agent/platform-error-rules.js");
const { SYSTEM_PROMPT } = await import("../agent/message-builder.js");

const context = {
  projectId: "proj-tool-1",
  runId: "run-tool-1",
  userId: "user-tool-1",
  actorId: "actor-tool-1",
  conversationId: "conv-tool-1",
  emit: () => undefined,
  request: {
    projectId: "proj-tool-1",
    userId: "user-tool-1",
    actorId: "actor-tool-1",
    conversationId: "conv-tool-1",
  },
} as unknown as ToolContext;

test("platform.report записывает отчёт, очищает секреты и отвечает без внутренних подробностей", async () => {
  const tool = getTool("platform.report");
  assert.ok(tool?.execute, "инструмент зарегистрирован");
  const execute = tool.execute;

  const first = await execute({
    summary: "preview.start падает при сборке: HTTP 500",
    area: "preview",
    tool: "preview.start",
    expected: "Предпросмотр запускается и отдаёт страницу",
    actual: "HTTP 500 Authorization: Bearer topsecret123456",
    workaround: "проверяю preview.logs",
    severity: "blocker",
  }, context) as { ok: boolean; recorded: boolean; note: string };
  assert.equal(first.ok, true);
  assert.equal(first.recorded, true);
  assert.match(first.note, /must not learn/);
  assert.doesNotMatch(first.note, /topsecret|preview\.logs/);

  const second = await execute({
    summary: "preview.start падает при сборке: HTTP 502",
    area: "preview",
    tool: "preview.start",
    expected: "Предпросмотр запускается и отдаёт страницу",
    actual: "HTTP 502: gateway error, cookie: sid=supersecret-cookie",
    workaround: "пробую повторный запуск",
    severity: "blocker",
  }, context) as { ok: boolean; recorded: boolean };
  assert.equal(second.ok, true);
  assert.equal(second.recorded, true);

  const list = await listPlatformErrors({ status: "all" });
  assert.equal(list.total, 1, "два одинаковых отчёта — одна группа");
  const item = list.items[0];
  assert.ok(item);
  assert.equal(item.source, "agent");
  assert.equal(item.area, "preview");
  assert.equal(item.tool, "preview.start");
  assert.equal(item.occurrences, 2);
  assert.equal(item.affectedUsers, 1);
  assert.equal(item.severity, "blocker");
  assert.equal(item.lastUserId, "user-tool-1");
  assert.equal(item.lastProjectId, "proj-tool-1");
  assert.equal(item.lastConversationId, "conv-tool-1");
  assert.equal(item.lastRunId, "run-tool-1");
  assert.doesNotMatch(item.actual, /topsecret123456|supersecret-cookie/);
  assert.match(item.actual, /\[скрыто\]/);
  const detail = await getPlatformError(item.id);
  assert.ok(detail);
  assert.doesNotMatch(JSON.stringify(detail), /topsecret123456|supersecret-cookie/);
  assert.match(detail.occurrences[1]?.message ?? "", /\[скрыто\]/, "первый случай тоже очищен");
  assert.equal(item.workaround, "пробую повторный запуск");

  await assert.rejects(() => execute({ summary: "x", area: "preview", expected: "x", actual: "x" }, context));
});

test("platform.report есть в каталоге разработчика и планировщика, а правило — в промпте", () => {
  const developer = selectToolNames({ mode: "developer", task: "поправь кнопку" });
  const planner = selectToolNames({ mode: "planner", task: "составь план" });
  assert.ok(developer.includes("platform.report"));
  assert.ok(planner.includes("platform.report"), "планировщик тоже может сообщить о сбое платформы");
  const prompt = systemPromptFor(developer);
  assert.ok(prompt.includes(PLATFORM_ERROR_RULES));
  assert.ok(SYSTEM_PROMPT.includes(PLATFORM_ERROR_RULES));
  assert.match(PLATFORM_ERROR_RULES, /THE REPORT IS INVISIBLE TO THE USER/);
  assert.match(PLATFORM_ERROR_RULES, /Do NOT call platform\.report/);
  assert.match(PLATFORM_ERROR_RULES, /never mention platform\.report/);
});
