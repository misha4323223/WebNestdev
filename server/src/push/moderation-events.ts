import { getUser } from "../auth/auth-store.js";
import { ABUSE_CATEGORY_LABELS, type AbuseCategory } from "../abuse/types.js";
import type { HostingAbuseCheck } from "../hosting/abuse-check/types.js";
import { notifyAdminPush, type AdminPushInput } from "./push-service.js";

/**
 * События публикаций, витрины и жалоб → push-уведомления удалённой админки.
 *
 * Как и `events.ts`, этот модуль не бросает ошибок: уведомление — побочный канал, и его сбой
 * не должен ломать публикацию сайта, включение витрины или приём жалобы.
 */

async function fire(input: AdminPushInput): Promise<void> {
  try {
    await notifyAdminPush(input);
  } catch (error) {
    console.warn("[push] событие " + input.event + " не отправлено: " + (error instanceof Error ? error.message : String(error)));
  }
}

async function emailFor(userId: string): Promise<string> {
  try {
    const user = await getUser(userId);
    if (user?.email) return user.email;
  } catch {
    // Аккаунт мог быть удалён — показываем id, а не теряем событие.
  }
  return userId;
}

function shortText(value: string, max = 80): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

/** Успешная публикация сайта: первая публикация и обновления уже живого сайта. */
export async function notifySitePublished(input: {
  siteId: string;
  slug: string;
  releaseId: string;
  ownerUserId: string;
  ownerEmail?: string;
  firstPublish: boolean;
  kind?: string;
}): Promise<void> {
  const email = input.ownerEmail ?? await emailFor(input.ownerUserId);
  await fire({
    topic: "hosting",
    event: input.firstPublish ? "hosting.published" : "hosting.release.published",
    title: input.firstPublish ? "Новый сайт опубликован" : "Сайт обновлён",
    body: shortText(input.slug + " · " + email, 160),
    route: "/hosting",
    key: "hosting.published:" + input.siteId,
  });
}

/** Владелец включил показ сайта на витрине или изменил карточку. */
export async function notifyShowcaseSubmitted(input: {
  siteId: string;
  title: string;
  ownerUserId: string;
  ownerEmail?: string;
  status: "pending" | "approved" | "hidden";
  created: boolean;
}): Promise<void> {
  const email = input.ownerEmail ?? await emailFor(input.ownerUserId);
  const statusNote = input.status === "pending" ? " · ждёт проверки" : "";
  await fire({
    topic: "showcase",
    event: input.created ? "showcase.entry.created" : "showcase.entry.updated",
    title: input.created ? "Новая карточка витрины" : "Карточка витрины обновлена",
    body: shortText(input.title + " · " + email + statusNote, 160),
    route: "/showcase/" + input.siteId,
    key: "showcase.entry:" + input.siteId,
  });
}

/** Владелец снял показ сайта с витрины. */
export async function notifyShowcaseRemoved(input: {
  siteId: string;
  title: string;
  ownerUserId: string;
  ownerEmail?: string;
}): Promise<void> {
  const email = input.ownerEmail ?? await emailFor(input.ownerUserId);
  await fire({
    topic: "showcase",
    event: "showcase.entry.removed",
    title: "Карточка снята с витрины",
    body: shortText(input.title + " · " + email, 160),
    route: "/showcase",
    key: "showcase.entry:" + input.siteId,
  });
}

/** Новая жалоба с публичной формы `/legal/abuse`. */
export async function notifyAbuseComplaintCreated(input: {
  id: string;
  category: AbuseCategory;
  targetHost: string;
  description: string;
}): Promise<void> {
  const label = ABUSE_CATEGORY_LABELS[input.category] ?? "Жалоба";
  await fire({
    topic: "abuse",
    event: "abuse.complaint.created",
    title: "Новая жалоба",
    body: shortText(label + " · " + input.targetHost + " · " + input.description, 160),
    route: "/abuse/" + input.id,
    key: "abuse.complaint:" + input.id,
  });
}

/** Автопроверка нашла нарушение: сайт помечен или снят с публикации. */
export async function notifyHostingAbuseCheck(check: Pick<
  HostingAbuseCheck,
  "siteId" | "slug" | "host" | "userId" | "status" | "action" | "actionNote" | "findings"
>): Promise<void> {
  if (check.action !== "flagged" && check.action !== "suspended") return;
  const email = await emailFor(check.userId);
  const suspended = check.action === "suspended";
  const firstFinding = check.findings[0]?.title ?? "есть предупреждения";
  const detail = suspended && check.actionNote ? check.actionNote : firstFinding;
  await fire({
    topic: "abuse",
    event: suspended ? "hosting.abuse_check.suspended" : "hosting.abuse_check.flagged",
    title: suspended ? "Сайт снят автопроверкой" : "Подозрительный сайт",
    body: shortText((check.host || check.slug) + " · " + email + " · " + detail, 180),
    route: "/hosting",
    key: "hosting.abuse_check:" + check.siteId,
  });
}

/** Человек заполнил знакомство до шага с идеей проекта. */
export async function notifyOnboardingCompleted(input: {
  userId: string;
  email?: string;
  role?: string;
  idea: string;
  source?: string;
}): Promise<void> {
  const email = input.email ?? await emailFor(input.userId);
  const parts = [email];
  if (input.role) parts.push(input.role);
  if (input.source) parts.push(input.source);
  parts.push(input.idea);
  await fire({
    topic: "signups",
    event: "user.onboarding",
    title: "Знакомство заполнено",
    body: shortText(parts.join(" · "), 160),
    route: "/onboarding",
    key: "user.onboarding:" + input.userId,
  });
}
