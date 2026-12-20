/**
 * Карточка сайта на публичной витрине (`/showcase`).
 *
 * Запись необязательна: сайт публикуется и работает без неё. Владелец включает показ
 * переключателем во вкладке «Публикация», а модуль хранит только то, что нужно карточке.
 *
 * Статусы:
 * - `approved` — карточка видна на витрине;
 * - `pending` — ждёт проверки модератором (режим премодерации);
 * - `hidden` — карточку скрыл модератор, причина лежит в `moderationNote`.
 */
export type ShowcaseCategory = "site" | "shop" | "app" | "game";
export type ShowcaseEntryStatus = "pending" | "approved" | "hidden";

/** Режим модерации: `post` — карточка видна сразу, `pre` — после одобрения. */
export type ShowcaseModerationMode = "post" | "pre";

export type ShowcaseEntry = {
  siteId: string;
  projectId: string;
  userId: string;
  title: string;
  summary: string;
  category: ShowcaseCategory;
  /** Подпись автора; пустая строка — не показывать. */
  authorName: string;
  /** Ссылка на обложку (хранилище медиа или локальный маршрут); пустая строка — заглушка. */
  coverUrl: string;
  status: ShowcaseEntryStatus;
  /** Причина скрытия для владельца; пустая строка — без пояснения. */
  moderationNote: string;
  createdAt: string;
  updatedAt: string;
};

export type ShowcaseEntryInput = {
  siteId: string;
  projectId: string;
  userId: string;
  title: string;
  summary: string;
  category: ShowcaseCategory;
  authorName: string;
  /** Статус новой карточки; у существующей статус не меняется. */
  status?: ShowcaseEntryStatus;
  now?: string;
};
