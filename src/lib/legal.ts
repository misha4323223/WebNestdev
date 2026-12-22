/**
 * Юридические документы и реквизиты продавца — в одном месте.
 *
 * Ссылки на документы стоят в подвале главной, на экране входа, в окне тарифов и в
 * cookie-баннере. Если бы каждая поверхность помнила свой адрес, половина ссылок вела бы в
 * никуда после переименования страницы, а реквизиты в оферте и в подвале разошлись бы. Поэтому
 * маршрут, название и данные продавца лежат здесь, а тексты — в features/legal/legal-docs.ts.
 */

export type LegalDocId =
  | "offer"
  | "terms"
  | "abuse"
  | "vulnerability"
  | "privacy"
  | "subprocessors"
  | "consent"
  | "cookies"
  | "payments"
  | "marketing"
  | "security"
  | "contacts";

export type LegalDocMeta = {
  id: LegalDocId;
  title: string;
  short: string;
  summary: string;
  group: "Договор" | "Правила" | "Данные" | "Оплата" | "Согласия" | "Сведения";
  /** У страницы безопасности своя дата: она меняется чаще остальных документов. */
  updated?: string;
};

export const SITE = {
  name: "NestDev",
  domain: "nestdev.ru",
  url: "https://nestdev.ru",
  /** Редакция документов: одна дата на все страницы, чтобы не расходились версии. */
  updated: "22 декабря 2026 г.",
  version: "3.0",
};

/**
 * Реквизиты продавца. Пустые поля не выдумываются: на странице они показываются заметной
 * пометкой «заполните», иначе недозаполненная оферта выглядит как готовая.
 *
 * Статус взят из документации проекта по оплате: продавец — плательщик НПД, поэтому ОГРНИП
 * не нужен. Если продавец — ИП или ООО, здесь меняются status, fullName и ogrnip,
 * а в docs/LEGAL.md описан порядок публикации.
 */
export const SELLER = {
  status: "Плательщик НПД",
  /** Для плательщика НПД обязательны ФИО полностью и ИНН; ОГРНИП отсутствует. */
  fullName: "Пимашин Михаил Игоревич",
  inn: "711612442203",
  ogrnip: "",
  city: "Тульская обл., г. Донской",
  email: "nestdev@mail.ru",
  phone: "+7 953 181-41-36",
  phoneHref: "+79531814136",
  supportHours: "Пн–Пт, 10:00–19:00 (МСК)",
  site: "https://nestdev.ru",
};

/**
 * Подписи для незаполненных реквизитов. Пустая строка в оферте выглядит как готовая редакция,
 * поэтому на странице вместо неё стоит заметная пометка с тем, что именно нужно вписать.
 */
export const REQUISITE_HINTS = {
  fullName: "ФИО полностью",
  city: "город",
  ogrnip: "ОГРНИП, если продавец — ИП",
};

export function requisite(value: string, hint: string): { pending: boolean; text: string } {
  return value.trim() ? { pending: false, text: value.trim() } : { pending: true, text: hint };
}

export const LEGAL_DOCS: LegalDocMeta[] = [
  {
    id: "offer",
    title: "Публичная оферта",
    short: "Оферта",
    summary: "Договор возмездного оказания услуг: предмет, оплата, приёмка, возврат и ответственность.",
    group: "Договор",
    updated: "27 октября 2026 г.",
  },
  {
    id: "terms",
    title: "Пользовательское соглашение",
    short: "Соглашение",
    summary: "Правила работы с аккаунтом, проектами, ИИ-функциями и допустимое использование сервиса.",
    group: "Договор",
    updated: "22 декабря 2026 г.",
  },
  {
    id: "abuse",
    title: "Жалобы на нарушения и модерация",
    short: "Жалобы",
    summary: "Что запрещено размещать, как сообщить о нарушении и как обжаловать ограничение доступа.",
    group: "Правила",
    updated: "22 ноября 2026 г.",
  },
  {
    id: "vulnerability",
    title: "Раскрытие уязвимостей",
    short: "Уязвимости",
    summary: "Как сообщить о проблеме безопасности и почему добросовестное исследование не считается нарушением.",
    group: "Правила",
    updated: "22 декабря 2026 г.",
  },
  {
    id: "privacy",
    title: "Политика обработки персональных данных",
    short: "Персональные данные",
    summary: "Какие данные собираем, зачем, кому передаём, сколько храним и как отозвать согласие.",
    group: "Данные",
    updated: "22 декабря 2026 г.",
  },
  {
    id: "subprocessors",
    title: "Третьи лица и субпроцессоры",
    short: "Субпроцессоры",
    summary: "Кто помогает работе Сервиса: платежи, облако, почта, вход и модель ИИ, — и какие документы действуют.",
    group: "Данные",
    updated: "22 декабря 2026 г.",
  },
  {
    id: "consent",
    title: "Согласие на обработку персональных данных",
    short: "Согласие",
    summary: "Текст согласия, которое вы даёте при регистрации и оплате подписки.",
    group: "Данные",
    updated: "27 октября 2026 г.",
  },
  {
    id: "cookies",
    title: "Политика cookie",
    short: "Cookie",
    summary: "Какие cookie и локальные настройки нужны для входа, предпросмотра, удобства и аналитики.",
    group: "Данные",
    updated: "22 декабря 2026 г.",
  },
  {
    id: "payments",
    title: "Оплата, подписка и возврат",
    short: "Оплата и возврат",
    summary: "Тарифы, способы оплаты, продление подписки и порядок возврата денег.",
    group: "Оплата",
    updated: "27 октября 2026 г.",
  },
  {
    id: "marketing",
    title: "Согласие на рекламные сообщения",
    short: "Реклама",
    summary: "Как согласиться на письма о продукте и как отказаться в один клик.",
    // Согласие на рекламу — не документ об оплате: подпись группы стоит над заголовком
    // страницы и при печати, и «ОПЛАТА» над текстом, где ничего не оплачивают, путала.
    group: "Согласия",
    updated: "27 октября 2026 г.",
  },
  {
    id: "security",
    title: "Безопасность платформы",
    short: "Безопасность",
    summary: "Как защищены аккаунт, данные, ключи и проекты.",
    group: "Сведения",
    updated: "22 декабря 2026 г.",
  },
  {
    id: "contacts",
    title: "Реквизиты и контакты",
    short: "Реквизиты",
    summary: "Продавец, ИНН, контакты поддержки и порядок юридически значимых обращений.",
    group: "Сведения",
    updated: "27 октября 2026 г.",
  },
];

export function legalDoc(id: LegalDocId): LegalDocMeta {
  const found = LEGAL_DOCS.find(doc => doc.id === id);
  if (!found) throw new Error("Неизвестный документ: " + id);
  return found;
}

export const legalPath = (id: LegalDocId) => "/legal/" + id;

/** Юридические страницы живут по обычным адресам: их можно открыть без входа и дать ссылку. */
export function isLegalPath(pathname: string): boolean {
  return pathname === "/legal" || pathname === "/legal/" || pathname.startsWith("/legal/");
}

export function legalDocFromPath(pathname: string): LegalDocId | null {
  const slug = pathname.replace(/^\/legal\/?/, "").replace(/\/+$/, "");
  return LEGAL_DOCS.some(doc => doc.id === slug) ? (slug as LegalDocId) : null;
}

/** Ссылки для подвала и форм: короткий список того, что нужно видеть до оплаты. */
export const LEGAL_FOOTER_LINKS: LegalDocId[] = [
  "offer",
  "terms",
  "abuse",
  "vulnerability",
  "privacy",
  "subprocessors",
  "security",
  "payments",
  "cookies",
  "contacts",
];
