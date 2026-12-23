import type { OrganizationAuditEntry } from "./types.js";

/** Язык заголовков и подписей в выгрузке журнала компании. */
export type AuditExportLocale = "ru" | "en";

const ACTION_LABELS: Record<AuditExportLocale, Record<string, string>> = {
  ru: {
    "organization.created": "Компания создана",
    "organization.renamed": "Компания переименована",
    "member.added": "Добавлен участник",
    "member.role_changed": "Изменена роль участника",
    "member.removed": "Участник удалён",
    "member.left": "Участник вышел из компании",
    "project.attached": "Проект привязан",
    "project.detached": "Проект отвязан",
    "project.created": "Создан проект компании",
    "credits.granted": "Начислены кредиты компании",
    "project.committed": "Создан коммит",
    "project.pushed": "Код отправлен в репозиторий",
    "project.release.started": "Запущен новый релиз",
    "project.release.rollback": "Откат к релизу",
    "invoice.created": "Выставлен счёт",
    "invoice.claimed": "Компания отметила оплату",
    "invoice.paid": "Оплата счёта подтверждена",
    "invoice.canceled": "Счёт отменён",
    "invoice.receipt": "Внесён чек",
    "billing.extended": "Доступ продлён вручную",
    "pilot.started": "Запущен пилот",
  },
  en: {
    "organization.created": "Company created",
    "organization.renamed": "Company renamed",
    "member.added": "Member added",
    "member.role_changed": "Member role changed",
    "member.removed": "Member removed",
    "member.left": "Member left the company",
    "project.attached": "Project attached",
    "project.detached": "Project detached",
    "project.created": "Company project created",
    "credits.granted": "Company credits granted",
    "project.committed": "Commit created",
    "project.pushed": "Code pushed to repository",
    "project.release.started": "New release started",
    "project.release.rollback": "Rolled back to release",
    "invoice.created": "Invoice issued",
    "invoice.claimed": "Company marked the invoice as paid",
    "invoice.paid": "Invoice payment confirmed",
    "invoice.canceled": "Invoice canceled",
    "invoice.receipt": "Receipt added",
    "billing.extended": "Access extended manually",
    "pilot.started": "Pilot started",
  },
};

const HEADERS: Record<AuditExportLocale, readonly string[]> = {
  ru: ["Дата и время (UTC)", "Действие", "Сотрудник", "Объект", "Детали"],
  en: ["Date and time (UTC)", "Action", "Employee", "Target", "Details"],
};

const ROLE_LABELS: Record<AuditExportLocale, Record<string, string>> = {
  ru: { owner: "владелец", admin: "администратор", member: "участник" },
  en: { owner: "owner", admin: "administrator", member: "member" },
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function dateOnly(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 10) : value;
}

function utcTimestamp(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
}

function shortRelease(value: string): string {
  return value.length > 18 ? `${value.slice(0, 18)}…` : value;
}

/** Объект действия — то же, что видно в журнале в кабинете компании. */
function targetText(entry: OrganizationAuditEntry): string {
  const details = entry.details ?? {};
  if (entry.action.startsWith("invoice.")) {
    const number = text(details.number);
    return number ? `№ ${number}` : entry.target;
  }
  if (entry.action.startsWith("member.")) return text(details.email) || entry.target;
  return text(details.name) || entry.target;
}

/** Подробности действия: репозиторий, ветка, комментарий, роль, сумма и сроки. */
function detailsText(entry: OrganizationAuditEntry, locale: AuditExportLocale): string {
  const details = entry.details ?? {};
  const parts: string[] = [];
  const add = (value: string) => {
    if (value) parts.push(value);
  };

  const repository = text(details.repository);
  const provider = text(details.provider);
  if (repository) add(provider ? `${repository} (${provider})` : repository);
  const branch = text(details.branch);
  if (branch) add(locale === "ru" ? `ветка ${branch}` : `branch ${branch}`);
  const message = text(details.message);
  if (message) add(`«${message}»`);
  const slug = text(details.slug);
  if (slug) add(slug);
  const releaseId = text(details.releaseId);
  if (releaseId && (entry.action === "project.release.rollback" || !slug)) add(shortRelease(releaseId));
  const sha = text(details.sha);
  if (sha) add(sha.slice(0, 7));

  const role = text(details.role);
  if (role) add(locale === "ru" ? `роль: ${ROLE_LABELS.ru[role] ?? role}` : `role: ${ROLE_LABELS.en[role] ?? role}`);
  const credits = num(details.credits);
  if (credits !== null) add(locale === "ru" ? `кредитов: ${credits}` : `credits: ${credits}`);
  const department = text(details.department);
  if (department) add(locale === "ru" ? `отдел «${department}»` : `department “${department}”`);
  const endsAt = text(details.endsAt);
  if (endsAt) add(locale === "ru" ? `до ${dateOnly(endsAt)}` : `until ${dateOnly(endsAt)}`);
  const amountRub = num(details.amountRub);
  if (amountRub !== null && entry.action.startsWith("invoice.")) {
    add(locale === "ru" ? `сумма: ${amountRub} ₽` : `amount: ${amountRub} RUB`);
  }
  const actNumber = text(details.actNumber);
  if (actNumber) add(locale === "ru" ? `акт № ${actNumber}` : `act No. ${actNumber}`);
  const paidUntil = text(details.paidUntil);
  if (paidUntil) add(locale === "ru" ? `оплачено до ${dateOnly(paidUntil)}` : `paid until ${dateOnly(paidUntil)}`);
  const receiptNumber = text(details.receiptNumber);
  if (receiptNumber) add(locale === "ru" ? `чек № ${receiptNumber}` : `receipt No. ${receiptNumber}`);
  const days = num(details.days);
  if (days !== null) add(locale === "ru" ? `дней: ${days}` : `days: ${days}`);
  const note = text(details.note);
  if (note) add(`«${note}»`);

  return parts.join(" · ");
}

/**
 * Ячейка CSV с разделителем `;`. Значения, которые Excel может принять за формулу
 * (`=`, `+`, `-`, `@`), получают ведущий апостроф: имя проекта или комментарий
 * из журнала не должен выполняться при открытии файла.
 */
function csvCell(value: string): string {
  let safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[;"\r\n]/.test(safe)) safe = `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

/**
 * Выгрузка журнала компании в CSV: UTF-8 с BOM (Excel открывает кириллицу без настроек),
 * разделитель `;`, даты в UTC ISO. Строки идут в том же порядке, что и в API журнала.
 */
export function renderOrganizationAuditCsv(entries: OrganizationAuditEntry[], locale: AuditExportLocale = "ru"): string {
  const lines = [HEADERS[locale].map(csvCell).join(";")];
  for (const entry of entries) {
    const action = ACTION_LABELS[locale][entry.action] ?? entry.action;
    lines.push([
      utcTimestamp(entry.at),
      action,
      entry.actorEmail,
      targetText(entry),
      detailsText(entry, locale),
    ].map(csvCell).join(";"));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

/** Безопасное имя файла: только латиница, цифры, дефис и дата выгрузки в UTC. */
export function auditExportFilename(orgId: string, now = new Date()): string {
  const safe = orgId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "company";
  return `company-audit-${safe}-${now.toISOString().slice(0, 10)}.csv`;
}
