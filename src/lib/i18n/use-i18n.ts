import { useMemo, useSyncExternalStore } from "react";
import { getLocale, setLocale, subscribeLocale, type Locale } from "./locale";
import { formatDate, formatNumber } from "./format";
import { pluralFor, translateFor } from "./translate";
import type { MessageKey, PluralKey } from "./messages";
import type { MessageParams } from "./types";

/**
 * Хук для компонентов: отдаёт переводчики, привязанные к текущему языку, и перерисовывает
 * компонент при его смене. Перевод берётся по зафиксированному языку, поэтому все строки одного
 * рендера согласованы между собой.
 */
export function useI18n() {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  return useMemo(() => ({
    locale,
    setLocale,
    t: (key: MessageKey, params?: MessageParams) => translateFor(locale, key, params),
    tp: (key: PluralKey, count: number, params?: MessageParams) => pluralFor(locale, key, count, params),
    formatDate: (value: string | number | Date | null | undefined, options?: Intl.DateTimeFormatOptions) => formatDate(value, options, locale),
    formatNumber: (value: number, options?: Intl.NumberFormatOptions) => formatNumber(value, options, locale),
  }), [locale]);
}

export type I18n = ReturnType<typeof useI18n>;

export type { Locale };
