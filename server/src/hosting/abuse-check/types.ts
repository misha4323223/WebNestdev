/**
 * Автопроверка опубликованного сайта после публикации.
 *
 * Проверка идёт в фоне и не задерживает и не отменяет публикацию. Она объединяет три источника:
 * правила содержимого релиза (формы, скрипты, запрещённые фразы), внешние списки угроз
 * (Google Web Risk и URLhaus, если заданы ключи) и модель платформы (если она настроена).
 * Критическая находка снимает сайт с публикации; предупреждение только помечает его для
 * администратора. Результат хранится отдельно от сайта и доступен через админский API.
 */

export const HOSTING_ABUSE_CHECK_STATUSES = ["clean", "suspicious", "blocked", "error"] as const;
export type HostingAbuseCheckStatus = (typeof HOSTING_ABUSE_CHECK_STATUSES)[number];

export const HOSTING_ABUSE_CHECK_ACTIONS = ["none", "flagged", "suspended"] as const;
export type HostingAbuseCheckAction = (typeof HOSTING_ABUSE_CHECK_ACTIONS)[number];

export type HostingAbuseFindingSource = "heuristics" | "web-risk" | "urlhaus" | "ai";
export type HostingAbuseFindingSeverity = "warning" | "critical";
export type HostingAbuseFindingCategory = "phishing" | "malware" | "fraud" | "illegal-content" | "other";

export type HostingAbuseFinding = {
  source: HostingAbuseFindingSource;
  severity: HostingAbuseFindingSeverity;
  category: HostingAbuseFindingCategory;
  title: string;
  /** Короткий фрагмент страницы или адрес, по которому видна причина. Без секретов. */
  evidence: string;
};

export type HostingAbuseSourceState = {
  state: "ok" | "skipped" | "error";
  detail?: string;
};

export type HostingAbuseSources = {
  heuristics: HostingAbuseSourceState;
  webRisk: HostingAbuseSourceState;
  urlhaus: HostingAbuseSourceState;
  ai: HostingAbuseSourceState;
};

export type HostingAbuseCheck = {
  siteId: string;
  releaseId: string;
  slug: string;
  userId: string;
  host: string;
  status: HostingAbuseCheckStatus;
  findings: HostingAbuseFinding[];
  sources: HostingAbuseSources;
  contentSha256: string;
  action: HostingAbuseCheckAction;
  actionNote: string;
  checkedAt: string;
  updatedAt: string;
};

export const HOSTING_ABUSE_CATEGORY_LABELS: Record<HostingAbuseFindingCategory, string> = {
  phishing: "Фишинг и поддельные формы",
  malware: "Вредоносные программы",
  fraud: "Мошенничество",
  "illegal-content": "Запрещённые материалы",
  other: "Другое нарушение",
};
