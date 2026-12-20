/**
 * Жалобы на нарушения с публичной страницы `/legal/abuse`.
 *
 * Категории и статусы хранятся строками и проверяются миграцией 010. Подписи нужны для
 * писем и админского разбора; интерфейс формы использует свои переводы с теми же кодами.
 */

export const ABUSE_CATEGORIES = [
  "illegal-content",
  "fraud-phishing",
  "copyright",
  "trademark",
  "privacy",
  "malware",
  "spam",
  "other",
] as const;

export type AbuseCategory = (typeof ABUSE_CATEGORIES)[number];

export const ABUSE_CATEGORY_LABELS: Record<AbuseCategory, string> = {
  "illegal-content": "Запрещённые материалы",
  "fraud-phishing": "Мошенничество и фишинг",
  copyright: "Авторские права",
  trademark: "Товарные знаки и бренды",
  privacy: "Личные данные и частная жизнь",
  malware: "Вредоносные программы",
  spam: "Спам и навязчивые рассылки",
  other: "Другое",
};

export const ABUSE_STATUSES = ["new", "reviewing", "resolved", "rejected"] as const;

export type AbuseStatus = (typeof ABUSE_STATUSES)[number];

export const ABUSE_STATUS_LABELS: Record<AbuseStatus, string> = {
  new: "Новая",
  reviewing: "На разборе",
  resolved: "Решена",
  rejected: "Отклонена",
};

/** Откуда пришла жалоба: поддомен платформы, свой домен пользователя или неизвестный адрес. */
export type AbuseTargetKind = "platform" | "custom" | "unknown";

export type AbuseComplaint = {
  id: string;
  /** Нормализованный адрес страницы, на которую жалуются. */
  targetUrl: string;
  /** Имя хоста без пути и порта. */
  targetHost: string;
  targetKind: AbuseTargetKind;
  /** Снимок сайта на момент жалобы: сайт могут удалить или переименовать до разбора. */
  siteId: string;
  siteSlug: string;
  siteOwnerId: string;
  category: AbuseCategory;
  description: string;
  evidence: string;
  name: string;
  contactEmail: string;
  status: AbuseStatus;
  adminNote: string;
  handledBy: string;
  handledByLabel: string;
  handledAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AbuseComplaintDraft = Pick<
  AbuseComplaint,
  | "targetUrl"
  | "targetHost"
  | "targetKind"
  | "siteId"
  | "siteSlug"
  | "siteOwnerId"
  | "category"
  | "description"
  | "evidence"
  | "name"
  | "contactEmail"
>;
