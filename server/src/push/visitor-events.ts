import { notifyAdminPush, type AdminPushInput } from "./push-service.js";

/**
 * Новый посетитель главной страницы → push в удалённую админку.
 *
 * Событие приходит один раз на устройство: браузер ставит метку и присылает её только при
 * первом заходе. Сбой отправки не ломает приём отметки.
 */

function shortText(value: string, max = 120): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

function sourceLabel(referrer: string): string {
  const trimmed = referrer.trim();
  if (!trimmed) return "прямой заход";
  try {
    const host = new URL(trimmed).hostname.replace(/^www\./i, "");
    return host ? "источник: " + host : "переход по ссылке";
  } catch {
    return "переход по ссылке";
  }
}

export function landingVisitorPush(input: {
  visitorId: string;
  referrer?: string;
  locale?: string;
}): AdminPushInput {
  const parts = [sourceLabel(input.referrer ?? "")];
  if (input.locale) parts.push(input.locale);
  return {
    topic: "visitors",
    event: "landing.visit",
    title: "Новый посетитель на главной",
    body: shortText(parts.join(" · "), 160),
    route: "/visitors",
    key: "landing.visit:" + input.visitorId,
  };
}

export async function notifyLandingVisitor(input: {
  visitorId: string;
  referrer?: string;
  locale?: string;
}): Promise<void> {
  const push = landingVisitorPush(input);
  try {
    await notifyAdminPush(push);
  } catch (error) {
    console.warn("[push] событие " + push.event + " не отправлено: " + (error instanceof Error ? error.message : String(error)));
  }
}
