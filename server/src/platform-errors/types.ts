/**
 * Внутренний канал ошибок платформы.
 *
 * Одно сообщение — одна группа одинаковых ошибок (по отпечатку) и отдельные случаи в
 * `platform_error_occurrences`. Группа нужна админке, чтобы одна и та же поломка у сотни
 * пользователей была одной строкой со счётчиком повторов, а не сотней одинаковых карточек.
 */

export const PLATFORM_ERROR_AREAS = [
  "preview",
  "files",
  "terminal",
  "build",
  "browser",
  "hosting",
  "deploy",
  "database",
  "integrations",
  "media",
  "agent",
  "ui",
  "account",
  "other",
] as const;
export type PlatformErrorArea = (typeof PLATFORM_ERROR_AREAS)[number];

export const PLATFORM_ERROR_AREA_LABELS: Record<PlatformErrorArea, string> = {
  preview: "Предпросмотр",
  files: "Файлы проекта",
  terminal: "Терминал и песочница",
  build: "Сборка и проверка",
  browser: "Браузерная проверка",
  hosting: "Хостинг и публикация",
  deploy: "Деплой и облака",
  database: "База данных",
  integrations: "Интеграции и доступы",
  media: "Генерация медиа",
  agent: "Агент и запуск",
  ui: "Интерфейс",
  account: "Аккаунт и лимиты",
  other: "Другое",
};

export const PLATFORM_ERROR_SEVERITIES = ["blocker", "degraded", "minor"] as const;
export type PlatformErrorSeverity = (typeof PLATFORM_ERROR_SEVERITIES)[number];

export const PLATFORM_ERROR_SEVERITY_LABELS: Record<PlatformErrorSeverity, string> = {
  blocker: "Блокирует работу",
  degraded: "Есть обход",
  minor: "Незначительно",
};

export const PLATFORM_ERROR_STATUSES = ["open", "in_progress", "resolved", "ignored"] as const;
export type PlatformErrorStatus = (typeof PLATFORM_ERROR_STATUSES)[number];

export const PLATFORM_ERROR_STATUS_LABELS: Record<PlatformErrorStatus, string> = {
  open: "Открыта",
  in_progress: "В работе",
  resolved: "Исправлена",
  ignored: "Игнорируется",
};

export const PLATFORM_ERROR_STATUS_FILTERS = ["active", "all", ...PLATFORM_ERROR_STATUSES] as const;
export type PlatformErrorStatusFilter = (typeof PLATFORM_ERROR_STATUS_FILTERS)[number];

export const PLATFORM_ERROR_SOURCES = ["agent", "auto"] as const;
export type PlatformErrorSource = (typeof PLATFORM_ERROR_SOURCES)[number];

export const PLATFORM_ERROR_SOURCE_LABELS: Record<PlatformErrorSource, string> = {
  agent: "Агент",
  auto: "Автоматически",
};

export const PLATFORM_ERROR_SORTS = ["last_seen", "occurrences", "first_seen"] as const;
export type PlatformErrorSort = (typeof PLATFORM_ERROR_SORTS)[number];

export type PlatformErrorItem = {
  id: string;
  title: string;
  area: PlatformErrorArea;
  severity: PlatformErrorSeverity;
  status: PlatformErrorStatus;
  tool: string;
  source: PlatformErrorSource;
  expected: string;
  actual: string;
  workaround: string;
  adminNote: string;
  occurrences: number;
  affectedUsers: number;
  affectedProjects: number;
  firstSeenAt: string;
  lastSeenAt: string;
  updatedAt: string;
  resolvedAt: string;
  lastUserId: string;
  lastProjectId: string;
  lastConversationId: string;
  lastRunId: string;
};

export type PlatformErrorOccurrence = {
  id: string;
  errorId: string;
  at: string;
  userId: string;
  actorId: string;
  projectId: string;
  conversationId: string;
  runId: string;
  tool: string;
  source: PlatformErrorSource;
  severity: PlatformErrorSeverity;
  message: string;
  workaround: string;
};

export type PlatformErrorSummary = {
  total: number;
  open: number;
  inProgress: number;
  resolved: number;
  ignored: number;
  active: number;
  affectedUsers: number;
  /** Сколько групп впервые пришли из автоматического сбора, а не от агента. */
  autoCaptured: number;
};

export type PlatformErrorListQuery = {
  status?: PlatformErrorStatusFilter;
  area?: PlatformErrorArea;
  source?: PlatformErrorSource;
  query?: string;
  days?: number;
  sort?: PlatformErrorSort;
  limit?: number;
  offset?: number;
};

export type PlatformErrorListResult = {
  items: PlatformErrorItem[];
  total: number;
  limit: number;
  offset: number;
  summary: PlatformErrorSummary;
};

export type PlatformErrorDetail = {
  item: PlatformErrorItem;
  occurrences: PlatformErrorOccurrence[];
  occurrencesTotal: number;
};

export function platformErrorCatalog() {
  return {
    areas: PLATFORM_ERROR_AREAS.map(value => ({ value, label: PLATFORM_ERROR_AREA_LABELS[value] })),
    severities: PLATFORM_ERROR_SEVERITIES.map(value => ({ value, label: PLATFORM_ERROR_SEVERITY_LABELS[value] })),
    statuses: PLATFORM_ERROR_STATUSES.map(value => ({ value, label: PLATFORM_ERROR_STATUS_LABELS[value] })),
    sources: PLATFORM_ERROR_SOURCES.map(value => ({ value, label: PLATFORM_ERROR_SOURCE_LABELS[value] })),
    sorts: [...PLATFORM_ERROR_SORTS],
    statusFilters: [...PLATFORM_ERROR_STATUS_FILTERS],
  };
}

export function isPlatformErrorArea(value: unknown): value is PlatformErrorArea {
  return typeof value === "string" && (PLATFORM_ERROR_AREAS as readonly string[]).includes(value);
}

export function isPlatformErrorSeverity(value: unknown): value is PlatformErrorSeverity {
  return typeof value === "string" && (PLATFORM_ERROR_SEVERITIES as readonly string[]).includes(value);
}

export function isPlatformErrorStatus(value: unknown): value is PlatformErrorStatus {
  return typeof value === "string" && (PLATFORM_ERROR_STATUSES as readonly string[]).includes(value);
}

export function isPlatformErrorSource(value: unknown): value is PlatformErrorSource {
  return typeof value === "string" && (PLATFORM_ERROR_SOURCES as readonly string[]).includes(value);
}
