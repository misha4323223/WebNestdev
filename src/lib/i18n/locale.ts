/**
 * Язык интерфейса — одно глобальное состояние на вкладку.
 *
 * Компоненты подписываются на него через `useI18n` (`useSyncExternalStore`), поэтому смена языка
 * перерисовывает только те места, где есть перевод, и не требует перезагрузки страницы. Сам модуль
 * не знает ни про аккаунт, ни про localStorage: выбор хранит `lib/preferences.ts`, а здесь лежит
 * только значение и уведомление подписчиков.
 */

export const localeTags = { ru: "ru-RU", en: "en-US" } as const;

export type Locale = keyof typeof localeTags;

/** Названия языков не переводятся: человек ищет свой язык на самом языке. */
export const localeOptions: { id: Locale; label: string; short: string }[] = [
  { id: "ru", label: "Русский", short: "RU" },
  { id: "en", label: "English", short: "EN" },
];

export function isLocale(value: unknown): value is Locale {
  return value === "ru" || value === "en";
}

let current: Locale = "ru";
const listeners = new Set<() => void>();

export function getLocale(): Locale {
  return current;
}

/**
 * Смена языка. Подписчики узнают о ней синхронно, атрибут `lang` документа обновляется здесь же:
 * от него зависят переносы, озвучка и автоперевод браузера.
 */
export function setLocale(locale: Locale) {
  if (!isLocale(locale) || locale === current) return;
  current = locale;
  if (typeof document !== "undefined") document.documentElement.lang = locale;
  for (const listener of [...listeners]) listener();
}

export function subscribeLocale(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
