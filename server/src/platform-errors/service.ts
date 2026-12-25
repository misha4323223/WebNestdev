import { randomUUID } from "node:crypto";
import { notifyPlatformErrorReported } from "../push/platform-error-events.js";
import {
  platformErrorFingerprint,
  redactSensitiveText,
  reportTitleFromText,
} from "./redact.js";
import { recordPlatformError } from "./store.js";
import {
  isPlatformErrorArea,
  isPlatformErrorSeverity,
  type PlatformErrorArea,
  type PlatformErrorSeverity,
  type PlatformErrorSource,
} from "./types.js";

/**
 * Сервис внутреннего канала ошибок платформы.
 *
 * Принимает уже проверенный или автоматически собранный отчёт, очищает текст от секретов,
 * считает отпечаток и пишет в хранилище. Никогда не бросает: сбой канала не должен ломать
 * инструмент или запуск агента. Push админам уходит только на первый случай или при
 * возврате исправленной ошибки — повторные случаи не спамят.
 */

export type PlatformErrorServiceInput = {
  source: PlatformErrorSource;
  summary: string;
  area: PlatformErrorArea;
  tool?: string;
  expected?: string;
  actual: string;
  workaround?: string;
  severity?: PlatformErrorSeverity;
  userId?: string;
  actorId?: string;
  projectId?: string;
  conversationId?: string;
  runId?: string;
  now?: Date;
};

export type PlatformErrorServiceResult = {
  ok: boolean;
  id?: string;
  created?: boolean;
  reopened?: boolean;
  occurrences?: number;
  deduplicated?: boolean;
  error?: string;
};

function cleanText(value: string | undefined, max: number): string {
  return redactSensitiveText(value ?? "", max * 2).slice(0, max).trim();
}

function cleanId(value: string | undefined): string {
  return typeof value === "string" ? value.trim().slice(0, 120) : "";
}

function cleanTool(value: string | undefined): string {
  const tool = (value ?? "").trim().toLowerCase();
  return /^[a-z][a-z0-9_.-]{1,79}$/.test(tool) ? tool : "";
}

export async function reportPlatformError(input: PlatformErrorServiceInput): Promise<PlatformErrorServiceResult> {
  try {
    const area: PlatformErrorArea = isPlatformErrorArea(input.area) ? input.area : "other";
    const tool = cleanTool(input.tool);
    const actual = cleanText(input.actual, 2000);
    const summarySource = cleanText(input.summary, 240) || reportTitleFromText(actual || "Ошибка платформы", 200);
    const summary = cleanText(summarySource, 200) || "Ошибка платформы";
    const expected = cleanText(input.expected, 600);
    const workaround = cleanText(input.workaround, 600);
    const severity: PlatformErrorSeverity = isPlatformErrorSeverity(input.severity) ? input.severity : "degraded";
    const source: PlatformErrorSource = input.source === "auto" ? "auto" : "agent";
    const now = input.now ?? new Date();
    const fingerprint = platformErrorFingerprint({ area, tool, summary, actual });
    const title = reportTitleFromText(summary, 200);

    const saved = await recordPlatformError({
      id: randomUUID(),
      fingerprint,
      title,
      area,
      severity,
      tool,
      expected: expected || "Возможность платформы должна работать при корректных действиях агента и пользователя.",
      actual: actual || summary,
      workaround,
      source,
      userId: cleanId(input.userId),
      actorId: cleanId(input.actorId),
      projectId: cleanId(input.projectId),
      conversationId: cleanId(input.conversationId),
      runId: cleanId(input.runId),
      now: now.toISOString(),
    });

    if (saved.created || saved.reopened) {
      void notifyPlatformErrorReported({
        id: saved.id,
        title,
        area,
        severity,
        reopened: saved.reopened,
      }).catch(() => undefined);
    }

    return {
      ok: true,
      id: saved.id,
      created: saved.created,
      reopened: saved.reopened,
      occurrences: saved.occurrences,
      deduplicated: !saved.created,
    };
  } catch (error) {
    console.error(
      "[platform-errors] не удалось сохранить отчёт: " +
      (error instanceof Error ? error.message : String(error)),
    );
    return { ok: false, error: "Не удалось сохранить отчёт" };
  }
}
