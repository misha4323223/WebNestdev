import { getLocale, localeTags, type Locale } from "./locale";

/**
 * Даты и числа по выбранному языку. Раньше локаль была зашита как `ru-RU` в каждом вызове, поэтому
 * английский интерфейс показывал бы «8 дек. 2026 г.» — здесь локаль берётся из того же состояния,
 * что и перевод.
 */
const dateFormats = new Map<string, Intl.DateTimeFormat>();
const numberFormats = new Map<string, Intl.NumberFormat>();

function key(locale: Locale, options: object) {
  return locale + "|" + JSON.stringify(options);
}

export function formatDate(
  value: string | number | Date | null | undefined,
  options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" },
  locale: Locale = getLocale(),
): string {
  if (value === null || value === undefined || value === "") return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const cacheKey = key(locale, options);
  let formatter = dateFormats.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(localeTags[locale], options);
    dateFormats.set(cacheKey, formatter);
  }
  return formatter.format(date);
}

export function formatNumber(value: number, options: Intl.NumberFormatOptions = {}, locale: Locale = getLocale()): string {
  const cacheKey = key(locale, options);
  let formatter = numberFormats.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.NumberFormat(localeTags[locale], options);
    numberFormats.set(cacheKey, formatter);
  }
  return formatter.format(value);
}
