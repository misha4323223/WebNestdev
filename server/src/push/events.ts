import { getUser } from "../auth/auth-store.js";
import { notifyAdminPush, type AdminPushInput } from "./push-service.js";

/**
 * События платформы → push-уведомления админки.
 *
 * Все функции намеренно не бросают ошибок: уведомление — побочный канал, и его сбой не должен
 * ломать регистрацию, оплату, обращение или ответ агента.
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

export function notifyUserRegistered(input: { userId: string; email: string }): Promise<void> {
  return fire({
    topic: "signups",
    event: "user.registered",
    title: "Новый клиент",
    body: input.email + " зарегистрировался",
    route: "/clients",
    key: "user.registered:" + input.userId,
  });
}

export async function notifyPaymentSucceeded(input: {
  userId: string;
  planName: string;
  amountRub: number;
  invId: number;
  email?: string;
}): Promise<void> {
  const email = input.email ?? await emailFor(input.userId);
  return fire({
    topic: "payments",
    event: "payment.paid",
    title: "Оплата",
    body: email + " · " + input.planName + " · " + String(input.amountRub) + " ₽",
    route: "/money",
    key: "payment.paid:" + input.invId,
  });
}

export async function notifySubscriptionExpiring(input: {
  userId: string;
  planName: string;
  renewsAt: string;
  hoursLeft: number;
  email?: string;
}): Promise<void> {
  const email = input.email ?? await emailFor(input.userId);
  return fire({
    topic: "payments",
    event: "subscription.expiring",
    title: "Подписка истекает",
    body: email + " · " + input.planName + " · осталось " + input.hoursLeft + " ч",
    route: "/money",
    key: "subscription.expiring:" + input.userId + ":" + input.renewsAt,
  });
}

function unitLabel(unit: string): string {
  if (unit === "percent") return "%";
  if (unit === "hours") return " ч";
  return "";
}

function checkProblem(check: { label: string; value?: number | null; unit?: string; detail?: string }): string {
  const parts: string[] = [];
  if (check.value !== null && check.value !== undefined) parts.push(String(check.value) + unitLabel(check.unit ?? ""));
  const value = parts.join("");
  return check.label + (value ? " " + value : "") + (check.detail ? " (" + check.detail + ")" : "");
}

export function notifyPlatformIncident(input: {
  checks: Array<{ label: string; value?: number | null; unit?: string; detail?: string }>;
}): Promise<void> {
  const problems = input.checks.map(checkProblem).filter(Boolean);
  return fire({
    topic: "incidents",
    event: "health.danger",
    title: "Сбой платформы",
    body: shortText(problems.join("; ") || "Проверка здоровья не прошла", 200),
    route: "/failures",
    key: "health.danger",
  });
}

export function notifyCriticalIncident(input: { id: string; title: string }): Promise<void> {
  return fire({
    topic: "incidents",
    event: "incident.critical",
    title: "Отказ",
    body: shortText(input.title, 200),
    route: "/failures",
    key: "incident.critical:" + input.id,
  });
}

export async function notifyNodePressure(node: {
  id: string;
  memoryTotalMb: number;
  memoryUsedMb: number;
  diskTotalMb: number;
  diskFreeMb: number;
}): Promise<void> {
  const memoryFreePercent = node.memoryTotalMb > 0
    ? Math.max(0, Math.min(100, ((node.memoryTotalMb - node.memoryUsedMb) / node.memoryTotalMb) * 100))
    : null;
  const diskUsedPercent = node.diskTotalMb > 0
    ? Math.max(0, Math.min(100, ((node.diskTotalMb - node.diskFreeMb) / node.diskTotalMb) * 100))
    : null;
  const memoryLow = memoryFreePercent !== null && memoryFreePercent < 10;
  const diskFull = diskUsedPercent !== null && diskUsedPercent > 90;
  if (!memoryLow && !diskFull) return;
  const memoryLabel = memoryFreePercent === null ? "н/д" : Math.round(memoryFreePercent) + " %";
  const diskLabel = diskUsedPercent === null ? "н/д" : Math.round(diskUsedPercent) + " %";
  await fire({
    topic: "nodes",
    event: "node.pressure",
    title: "Узел переполнен",
    body: node.id + ": память " + memoryLabel + " · диск " + diskLabel,
    route: "/nodes",
    key: "node.pressure:" + node.id,
  });
}

export async function notifyQuotaExhausted(input: { userId: string; what: string; key?: string }): Promise<void> {
  const email = await emailFor(input.userId);
  await fire({
    topic: "nodes",
    event: "quota.exhausted",
    title: "Квота выбрана",
    body: email + " · " + input.what,
    route: "/quotas",
    key: "quota.exhausted:" + input.userId + ":" + (input.key ?? input.what),
  });
}

export function notifyNewSupportTicket(input: { id: string; category: string; description: string }): Promise<void> {
  const category = input.category === "bug" ? "Ошибка" : "Идея";
  return fire({
    topic: "support",
    event: "support.ticket.created",
    title: "Новое обращение",
    body: category + ": " + shortText(input.description),
    route: "/support/" + input.id,
    key: "support.created:" + input.id,
  });
}

export function notifyClientSupportReply(input: {
  ticketId: string;
  email: string;
  body: string;
  messageId?: string;
}): Promise<void> {
  return fire({
    topic: "support",
    event: "support.ticket.reply",
    title: "Ответ клиента",
    body: input.email + ": " + shortText(input.body),
    route: "/support/" + input.ticketId,
    key: "support.reply:" + input.ticketId + ":" + (input.messageId ?? input.body),
  });
}

export type CompanyInvoicePushInput = {
  invoiceId: string;
  orgName: string;
  invoiceNumber: string;
  amountRub: number;
  planName?: string;
};

function rubLabel(value: number): string {
  return new Intl.NumberFormat("ru-RU").format(Math.round(value)) + " ₽";
}

/** Компания нажала «Я оплатил»: владельцу нужно проверить поступление денег. */
export function companyInvoiceClaimedPush(input: CompanyInvoicePushInput): AdminPushInput {
  const plan = input.planName ? " · " + input.planName : "";
  return {
    topic: "payments",
    event: "company.invoice.claimed",
    title: "Счёт компании ждёт проверки",
    body: shortText(input.orgName + " · счёт № " + input.invoiceNumber + " · " + rubLabel(input.amountRub) + plan, 160),
    route: "/money",
    key: "company.invoice.claimed:" + input.invoiceId,
  };
}

/** Оплата компании подтверждена: доступ продлён, акт создан. */
export function companyInvoiceConfirmedPush(input: CompanyInvoicePushInput & { actNumber?: string; paidUntil?: string }): AdminPushInput {
  const act = input.actNumber ? " · акт " + input.actNumber : "";
  return {
    topic: "payments",
    event: "company.invoice.paid",
    title: "Оплата компании подтверждена",
    body: shortText(input.orgName + " · счёт № " + input.invoiceNumber + " · " + rubLabel(input.amountRub) + act, 160),
    route: "/money",
    key: "company.invoice.paid:" + input.invoiceId,
  };
}

export function notifyCompanyInvoiceClaimed(input: CompanyInvoicePushInput): Promise<void> {
  return fire(companyInvoiceClaimedPush(input));
}

export function notifyCompanyInvoiceConfirmed(input: CompanyInvoicePushInput & { actNumber?: string; paidUntil?: string }): Promise<void> {
  return fire(companyInvoiceConfirmedPush(input));
}
