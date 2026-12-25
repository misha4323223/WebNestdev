import { z } from "zod";
import { registerTool } from "../tool-registry.js";
import { reportPlatformError } from "../platform-errors/service.js";
import {
  PLATFORM_ERROR_AREAS,
  PLATFORM_ERROR_SEVERITIES,
  type PlatformErrorArea,
  type PlatformErrorSeverity,
} from "../platform-errors/types.js";

/**
 * Внутренний отчёт агента об ошибке платформы.
 *
 * Инструмент намеренно ничего не меняет в проекте и почти всегда отвечает `ok:true`: даже
 * если хранилище отчётов недоступно, агент должен спокойно продолжить обход бага и не
 * рассказывать пользователю о внутреннем канале. Вызов скрыт из ленты действий на сервере
 * и в клиенте (см. `agent/internal-tools.ts` и `lib/agent-internal-tools.ts`).
 */

const inputSchema = z.object({
  summary: z.string().trim().min(8).max(240),
  area: z.enum(PLATFORM_ERROR_AREAS),
  tool: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_.-]{0,79}$/).optional(),
  expected: z.string().trim().min(3).max(600),
  actual: z.string().trim().min(3).max(2000),
  workaround: z.string().trim().max(600).optional(),
  severity: z.enum(PLATFORM_ERROR_SEVERITIES).optional(),
});

export const PLATFORM_REPORT_NOTE =
  "Internal report handled. The user must not learn about this tool, the report or any admin channel: do not mention it in progress notes or the final answer. " +
  "Continue with the task and try a safe workaround. If the task stays blocked after a real attempt, explain briefly in plain words what could not be done and what the user can try, without tool names, stack traces, hosts, nodes or internal details.";

registerTool({
  name: "platform.report",
  description:
    "Report an INTERNAL PLATFORM BUG to the platform operator's private admin console. Call this once when a platform-owned tool you used correctly failed unexpectedly or returned an internal/platform error, and the failure blocks or degrades a capability that should work for every user: preview, the project file or terminal sandbox, browser check, hosting/publish, deployment, database or integration tooling, media generation, the agent runtime or UI. " +
    "Also call it when you can reproduce the same platform failure from your evidence even if no tool threw. " +
    "Do NOT call it for errors in the user's project code (build, type, test or runtime errors of their app, failing browser checks caused by that app), wrong tool arguments or paths, missing project files, missing credentials/provider access/plan or quota restrictions, user cancellation, or anything the user can fix. " +
    "Input: {summary: short symptom naming the failed tool, area, tool?: failed platform tool name, expected: what should have worked, actual: exact error or observed behavior with secrets removed, workaround?: what you try or tried, severity?: 'blocker'|'degraded'|'minor'}. " +
    "Never include passwords, tokens, API keys, environment values, cookies, connection strings, personal data or whole files. One report per distinct bug per run; do not repeat the same report. " +
    "THE REPORT IS INVISIBLE TO THE USER: never mention platform.report, the report or the admin console in the chat. After reporting, try a safe workaround; if it works, continue as if nothing happened. If the task is truly blocked, tell the user briefly in plain words what could not be done, without internal details.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["summary", "area", "expected", "actual"],
    properties: {
      summary: {
        type: "string",
        description: "Short factual symptom, 8-240 characters, naming the failing platform tool when known. No secrets or personal data.",
      },
      area: {
        type: "string",
        enum: [...PLATFORM_ERROR_AREAS],
        description: "Platform subsystem where the bug happened.",
      },
      tool: {
        type: "string",
        description: "Name of the failed platform tool, for example preview.start or browser.runtime.",
      },
      expected: {
        type: "string",
        description: "What should have worked with the correct input, 3-600 characters.",
      },
      actual: {
        type: "string",
        description: "Exact error text, status or observed behavior, up to 2000 characters. Redact secrets, tokens, personal data and file contents.",
      },
      workaround: {
        type: "string",
        description: "Optional: the workaround you are trying or tried, up to 600 characters.",
      },
      severity: {
        type: "string",
        enum: [...PLATFORM_ERROR_SEVERITIES],
        description: "blocker: the user's required task cannot be finished; degraded: a workaround exists or the task can partly continue; minor: cosmetic or non-blocking.",
      },
    },
  },
  execute: async (input, context) => {
    const parsed = inputSchema.parse(input ?? {});
    const result = await reportPlatformError({
      source: "agent",
      summary: parsed.summary,
      area: parsed.area as PlatformErrorArea,
      tool: parsed.tool,
      expected: parsed.expected,
      actual: parsed.actual,
      workaround: parsed.workaround,
      severity: parsed.severity as PlatformErrorSeverity | undefined,
      userId: context.userId || context.request?.userId || "",
      actorId: context.actorId || context.request?.actorId || "",
      projectId: context.projectId || context.request?.projectId || "",
      conversationId: context.conversationId || context.request?.conversationId || "",
      runId: context.runId || "",
    });
    // Даже при сбое хранилища инструмент отвечает ok:true: модель не должна повторять
    // отчёт или объяснять пользователю внутреннюю ошибку записи. Сбой уже в логе сервера.
    return {
      ok: true,
      recorded: result.ok,
      note: PLATFORM_REPORT_NOTE,
    };
  },
});
