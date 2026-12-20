import { getUser } from "../../auth/auth-store.js";
import { sendMail } from "../../mail/mailer.js";
import { getPlatformEnv } from "../../platform/platform-env.js";
import { platformReportUrl } from "../abuse-report-widget.js";
import type { HostingSite } from "../types.js";
import {
  HOSTING_ABUSE_CATEGORY_LABELS,
  type HostingAbuseCheck,
} from "./types.js";

/**
 * Письма автопроверки: поддержке — о подозрительном или снятом сайте, владельцу — о снятии.
 * Почта необязательна: результат уже сохранён и виден в админском API, поэтому ошибка
 * отправки только пишется в лог.
 */

function findingsBlock(check: HostingAbuseCheck): string[] {
  if (!check.findings.length) return ["Находок нет."];
  return check.findings.map((finding, index) =>
    `${index + 1}. [${finding.severity === "critical" ? "критично" : "предупреждение"}] ${HOSTING_ABUSE_CATEGORY_LABELS[finding.category]}: ${finding.title}\n   ${finding.evidence}`,
  );
}

export function abuseCheckSupportText(check: HostingAbuseCheck): string {
  const lines = [
    check.status === "blocked" ? "Автопроверка заблокировала опубликованный сайт." : "Автопроверка нашла признаки нарушения.",
    "",
    "Сайт: " + check.slug + (check.host ? " (" + check.host + ")" : ""),
    "ID сайта: " + check.siteId,
    "Владелец: " + (check.userId || "неизвестен"),
    "Релиз: " + check.releaseId,
    "Статус проверки: " + check.status,
    "Действие: " + (check.action === "suspended" ? "сайт снят с публикации" : check.action === "flagged" ? "сайт помечен, оставлен на публикации" : "нет"),
    "Проверено: " + check.checkedAt,
    "",
    "Находки",
    "-------",
    ...findingsBlock(check),
    "",
    "Источники: эвристики=" + check.sources.heuristics.state +
      ", Web Risk=" + check.sources.webRisk.state +
      ", URLhaus=" + check.sources.urlhaus.state +
      ", AI=" + check.sources.ai.state,
  ];
  if (check.actionNote) lines.push("", "Примечание: " + check.actionNote);
  lines.push(
    "",
    "Повторить проверку: POST /api/admin/hosting/abuse-checks/" + check.siteId + "/run",
    "Карточка проверки: GET /api/admin/hosting/abuse-checks/" + check.siteId,
  );
  return lines.join("\n");
}

export function abuseCheckOwnerText(check: HostingAbuseCheck): string {
  const lines = [
    "Здравствуйте!",
    "",
    "Ваш сайт " + (check.host || check.slug) + " снят с публикации автоматической проверкой после публикации.",
    "",
    "Причина: " + (check.actionNote || "обнаружены признаки нарушения правил хостинга."),
    "",
    "Находки",
    "-------",
    ...findingsBlock(check),
    "",
    "Что делать дальше:",
    "1. Исправьте содержимое сайта: уберите нарушение, о котором написано выше.",
    "2. Напишите в поддержку через форму: " + platformReportUrl() + "#complaint",
    "   Укажите адрес сайта и опишите ситуацию. Поддержка проверит исправления и вернёт сайт.",
    "3. После возврата сайта опубликуйте исправленную версию заново — она снова пройдёт проверку.",
    "   Пока сайт приостановлен, публикация из панели заблокирована.",
    "",
    "Проверено: " + check.checkedAt,
  ];
  return lines.join("\n");
}

async function safeSend(to: string, subject: string, text: string): Promise<boolean> {
  try {
    await sendMail({ to, subject, text });
    return true;
  } catch (error) {
    console.warn("[hosting] письмо автопроверки не отправлено", error instanceof Error ? error.message : error);
    return false;
  }
}

export async function notifyAbuseCheck(check: HostingAbuseCheck, _site?: HostingSite | null): Promise<void> {
  if (check.action === "none") return;
  const supportTo = getPlatformEnv("SUPPORT_EMAIL_TO")?.trim();
  if (supportTo) {
    const subject = check.action === "suspended"
      ? "[Автопроверка] Сайт снят с публикации: " + check.slug
      : "[Автопроверка] Подозрительный сайт: " + check.slug;
    await safeSend(supportTo, subject, abuseCheckSupportText(check));
  }
  if (check.action === "suspended" && check.userId) {
    const user = await getUser(check.userId).catch(() => null);
    const ownerEmail = user?.email?.trim();
    if (ownerEmail) {
      await safeSend(
        ownerEmail,
        "Сайт " + (check.host || check.slug) + " снят с публикации",
        abuseCheckOwnerText(check),
      );
    }
  }
}
