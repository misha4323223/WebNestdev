import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Автоматический сбор сбоев платформенных инструментов: исключение или результат с явной
 * внутренней ошибкой попадает в канал, а ошибка ввода/обычный отказ — нет. Хранилище —
 * временный JSON-каталог.
 */
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "platform-errors-auto-"));

const { registerTool } = await import("../tool-registry.js");
const { executeTool } = await import("../agent/tool-executor.js");
const auto = await import("./auto-capture.js");
const { listPlatformErrors } = await import("./store.js");

registerTool({
  name: "preview.status",
  description: "тестовый инструмент предпросмотра",
  parameters: { type: "object" },
  execute: async input => {
    const mode = (input as { mode?: string } | null)?.mode;
    if (mode === "throw") throw new Error("sandbox runtime EIO: worker crashed");
    if (mode === "user") throw new Error("oldText не найден в файле");
    if (mode === "result") return { ok: false, code: "internal_error", error: "preview registry unavailable" };
    if (mode === "expected") return { ok: false, code: "unavailable", error: "browser check is disabled" };
    return { ok: true };
  },
});

registerTool({
  name: "project.check",
  description: "тестовый инструмент проверки",
  parameters: { type: "object" },
  execute: async () => ({ ok: false, code: "platform_error", error: "checker service unavailable" }),
});

registerTool({
  name: "fs.read",
  description: "тестовый инструмент файлов",
  parameters: { type: "object" },
  execute: async () => {
    throw new Error("unexpected filesystem failure EIO");
  },
});

const context = {
  runId: "run-auto-1",
  request: {
    projectId: "proj-auto-1",
    userId: "user-auto-1",
    actorId: "actor-auto-1",
    conversationId: "conv-auto-1",
  },
  emit: () => undefined,
} as unknown as Parameters<typeof executeTool>[1];

function call(name: string, args: Record<string, unknown>) {
  return { id: "call-" + name + "-" + String(args.mode ?? ""), name, arguments: args } as Parameters<typeof executeTool>[0];
}

test("классификация: платформенные сбои отличаются от ошибок ввода и обычных отказов", () => {
  assert.equal(auto.canAutoCaptureTool("preview.status"), true);
  assert.equal(auto.canAutoCaptureTool("preview.start"), false, "ошибка сборки проекта не должна уходить как ошибка платформы");
  assert.equal(auto.canAutoCaptureTool("project.check"), false);
  assert.equal(auto.canAutoCaptureTool("fs.read"), false);
  assert.equal(auto.canAutoCaptureTool("platform.report"), false);
  assert.equal(auto.areaForTool("preview.status"), "preview");
  assert.equal(auto.areaForTool("project.verify"), "build");
  assert.equal(auto.areaForTool("image.generate"), "media");
  assert.equal(auto.areaForTool("unknown.tool"), "other");

  assert.equal(auto.isUnexpectedToolError(new TypeError("Cannot read properties of undefined (reading 'id')")), true);
  assert.equal(auto.isUnexpectedToolError(new Error("oldText не найден в файле")), false);
  assert.equal(auto.isUnexpectedToolError(new Error("Preview is not running")), false);
  assert.equal(auto.isUnexpectedToolError(new Error("Укажите адрес сайта, например https://example.ru")), false);
  assert.equal(auto.isUnexpectedToolError(new Error("Путь картинки должен быть относительным и не выходить за пределы проекта")), false);
  assert.equal(auto.isUnexpectedToolError(Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" })), false);
  const zodLike = Object.assign(new Error("invalid input"), { name: "ZodError" });
  assert.equal(auto.isUnexpectedToolError(zodLike), false);
  const aborted = Object.assign(new Error("cancelled"), { name: "AbortError" });
  assert.equal(auto.isUnexpectedToolError(aborted), false);

  assert.deepEqual(auto.platformFailureFromResult({ ok: false, code: "internal_error", error: "boom" }), { code: "internal_error", message: "boom" });
  assert.deepEqual(auto.platformFailureFromResult({ ok: false, code: "platform_unavailable", error: "down" }), { code: "platform_unavailable", message: "down" });
  assert.equal(auto.platformFailureFromResult({ ok: false, code: "unavailable", error: "external" }), null);
  assert.equal(auto.platformFailureFromResult({ ok: false, error: "build failed" }), null);
  assert.equal(auto.platformFailureFromResult({ ok: false, error: "invalid input" }), null);
});

test("executeTool сам записывает неожиданный сбой разрешённого инструмента и не трогает остальные", async () => {
  await assert.rejects(
    () => executeTool(call("preview.status", { mode: "throw" }), context),
    /sandbox runtime EIO/,
    "ошибка инструмента не подменяется",
  );
  await assert.rejects(() => executeTool(call("preview.status", { mode: "user" }), context), /oldText/);
  await assert.rejects(() => executeTool(call("fs.read", { mode: "throw" }), context), /unexpected filesystem/);
  const result = await executeTool(call("preview.status", { mode: "result" }), context);
  assert.equal((result as { ok: boolean }).ok, false);
  await executeTool(call("preview.status", { mode: "expected" }), context);
  await executeTool(call("preview.status", { mode: "ok" }), context);
  const marked = await executeTool(call("project.check", {}), context);
  assert.equal((marked as { code: string }).code, "platform_error");

  await auto.flushAutoPlatformErrors();
  const list = await listPlatformErrors({ status: "all" });
  assert.equal(list.total, 3, "неожиданное исключение, internal_error и явная пометка platform_error");
  const thrown = list.items.find(item => item.actual.includes("sandbox runtime EIO"));
  assert.ok(thrown);
  assert.equal(thrown.source, "auto");
  assert.equal(thrown.area, "preview");
  assert.equal(thrown.tool, "preview.status");
  assert.equal(thrown.severity, "degraded");
  assert.equal(thrown.lastUserId, "user-auto-1");
  assert.equal(thrown.lastProjectId, "proj-auto-1");
  assert.equal(thrown.lastConversationId, "conv-auto-1");
  assert.equal(thrown.lastRunId, "run-auto-1");
  assert.match(thrown.title, /preview\.status: sandbox runtime EIO/);

  const fromResult = list.items.find(item => item.actual.includes("preview registry unavailable"));
  assert.ok(fromResult);
  assert.match(fromResult.actual, /^internal_error: /);
  assert.match(fromResult.title, /preview\.status: internal_error/);

  const explicit = list.items.find(item => item.actual.includes("checker service unavailable"));
  assert.ok(explicit, "явная пометка platform_error ловится у любого инструмента");
  assert.equal(explicit.tool, "project.check");
  assert.equal(explicit.area, "build");
  assert.equal(explicit.source, "auto");
  assert.match(explicit.actual, /^platform_error: /);
});
