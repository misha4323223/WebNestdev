import { formatDate, formatNumber } from "./format";
import { getLocale, type Locale } from "./locale";
import { catalogs, pluralCatalogs, type MessageKey, type PluralKey } from "./messages";
import type { MessageParams } from "./types";

const placeholder = /\{(\w+)\}/g;

/** Подстановка `{name}`. Неизвестный параметр остаётся как есть: это видно в интерфейсе и легко чинится. */
export function interpolate(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(placeholder, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * Перевод для конкретного языка. Сначала берётся словарь языка, затем русский оригинал: непереведённая
 * строка (второй этап перевода) показывает русский текст, а не ключ вроде `layout.sidebar.newChat`.
 */
export function translateFor(locale: Locale, key: MessageKey, params?: MessageParams): string {
  const template = catalogs[locale][key] ?? catalogs.ru[key] ?? key;
  return interpolate(template, params);
}

/** Перевод на текущий язык интерфейса. */
export function t(key: MessageKey, params?: MessageParams): string {
  return translateFor(getLocale(), key, params);
}

/** Форма множественного числа по правилам языка (`Intl.PluralRules`), а не по остатку от деления. */
export function pluralForm(locale: Locale, count: number): "one" | "few" | "many" | "other" {
  return new Intl.PluralRules(locale).select(count) as "one" | "few" | "many" | "other";
}

export function pluralFor(locale: Locale, key: PluralKey, count: number, params?: MessageParams): string {
  const form = pluralForm(locale, count);
  const own = pluralCatalogs[locale][key];
  const original = pluralCatalogs.ru[key];
  const template = own?.[form] ?? own?.other ?? original?.[form] ?? original?.other ?? "";
  return interpolate(template, { count: formatNumber(count, {}, locale), ...params });
}

/** Строка со счётчиком: `tp("layout.topbar.points", 3)` → «3 точки». */
export function tp(key: PluralKey, count: number, params?: MessageParams): string {
  return pluralFor(getLocale(), key, count, params);
}

export { formatDate, formatNumber };
