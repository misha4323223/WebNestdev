import {
  PLATFORM_ERROR_AREA_LABELS,
  PLATFORM_ERROR_SEVERITY_LABELS,
  type PlatformErrorArea,
  type PlatformErrorSeverity,
} from "../platform-errors/types.js";
import { notifyAdminPush, type AdminPushInput } from "./push-service.js";

/**
 * Push-уведомление админам о новой ошибке платформы.
 *
 * Тема `incidents` уже есть у подписок и уже имеет ночной дайджест. Уведомление уходит только
 * на первый случай или при возврате исправленной ошибки; за это отвечает сервис отчётов.
 * Функция не бросает: сбой push не должен влиять на запись отчёта.
 */

function shortText(value: string, max = 180): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

export function platformErrorPushInput(input: {
  id: string;
  title: string;
  area: PlatformErrorArea;
  severity: PlatformErrorSeverity;
  reopened?: boolean;
}): AdminPushInput {
  const area = PLATFORM_ERROR_AREA_LABELS[input.area] ?? PLATFORM_ERROR_AREA_LABELS.other;
  const severity = PLATFORM_ERROR_SEVERITY_LABELS[input.severity] ?? PLATFORM_ERROR_SEVERITY_LABELS.degraded;
  return {
    topic: "incidents",
    event: input.reopened ? "platform.error.reopened" : "platform.error.reported",
    title: input.reopened ? "Ошибка платформы вернулась" : "Ошибка платформы",
    body: shortText(area + " · " + severity + ": " + input.title, 180),
    route: "/failures",
    key: "platform.error:" + input.id,
  };
}

export async function notifyPlatformErrorReported(input: {
  id: string;
  title: string;
  area: PlatformErrorArea;
  severity: PlatformErrorSeverity;
  reopened?: boolean;
}): Promise<void> {
  const push = platformErrorPushInput(input);
  try {
    await notifyAdminPush(push);
  } catch (error) {
    console.warn("[push] событие " + push.event + " не отправлено: " + (error instanceof Error ? error.message : String(error)));
  }
}
