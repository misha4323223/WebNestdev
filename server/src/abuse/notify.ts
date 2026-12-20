import { getPlatformEnv } from "../platform/platform-env.js";
import { sendMail } from "../mail/mailer.js";
import { ABUSE_CATEGORY_LABELS, type AbuseComplaint } from "./types.js";

/**
 * Письмо о новой жалобе на ящик поддержки (`SUPPORT_EMAIL_TO`). Уведомление необязательное:
 * жалоба уже сохранена и доступна через админский API, поэтому ошибка почты только пишется в
 * лог и не превращает отправку формы в ошибку.
 */

export function complaintNotificationText(complaint: AbuseComplaint): string {
  const lines = [
    "Новая жалоба на нарушение.",
    "",
    "Номер: " + complaint.id,
    "Категория: " + ABUSE_CATEGORY_LABELS[complaint.category],
    "Адрес: " + complaint.targetUrl,
    "Тип адреса: " + complaint.targetKind,
  ];
  if (complaint.siteSlug) lines.push("Сайт: " + complaint.siteSlug + (complaint.siteId ? " (" + complaint.siteId + ")" : ""));
  if (complaint.siteOwnerId) lines.push("Владелец сайта: " + complaint.siteOwnerId);
  lines.push("Получена: " + complaint.createdAt);
  lines.push("", "Описание", "--------", complaint.description);
  if (complaint.evidence) lines.push("", "Доказательства и ссылки", "---------------------", complaint.evidence);
  if (complaint.name) lines.push("", "Заявитель: " + complaint.name);
  lines.push("Почта для ответа: " + (complaint.contactEmail || "не указана"));
  lines.push("", "Разбор — через админский API: GET /api/admin/abuse/complaints/" + complaint.id);
  return lines.join("\n");
}

export async function notifyAbuseComplaint(complaint: AbuseComplaint): Promise<boolean> {
  const to = getPlatformEnv("SUPPORT_EMAIL_TO")?.trim();
  if (!to) return false;
  try {
    await sendMail({
      to,
      subject: "[Жалоба] " + ABUSE_CATEGORY_LABELS[complaint.category] + " · " + complaint.targetHost,
      text: complaintNotificationText(complaint),
      ...(complaint.contactEmail ? { replyTo: complaint.contactEmail } : {}),
    });
    return true;
  } catch (error) {
    console.warn("[abuse] письмо о новой жалобе не отправлено", error instanceof Error ? error.message : error);
    return false;
  }
}
