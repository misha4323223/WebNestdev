/**
 * Выбор категорий cookie хранится на устройстве и переживает перезагрузку.
 *
 * Модуль отдельный от баннера, чтобы согласие читали и React-интерфейс, и загрузчик
 * аналитики: счётчик Метрики включается только после категории «Аналитика» и выключается,
 * если её сняли.
 */
export const COOKIE_CONSENT_KEY = "webnestdev.cookieConsent";
export const COOKIE_CONSENT_EVENT = "webnestdev:cookie-consent";
export const COOKIE_SETTINGS_EVENT = "webnestdev:cookie-settings";
const CONSENT_VERSION = 1;

export type CookieChoice = {
  version: number;
  necessary: true;
  analytics: boolean;
  functional: boolean;
  decidedAt: string;
};

export function readCookieChoice(): CookieChoice | null {
  try {
    const raw = localStorage.getItem(COOKIE_CONSENT_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<CookieChoice>;
    if (value.version !== CONSENT_VERSION || value.necessary !== true) return null;
    return {
      version: CONSENT_VERSION,
      necessary: true,
      analytics: value.analytics === true,
      functional: value.functional === true,
      decidedAt: typeof value.decidedAt === "string" ? value.decidedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/** Аналитические cookie разрешены только явным выбором в баннере или в настройках. */
export function hasAnalyticsConsent(): boolean {
  return readCookieChoice()?.analytics === true;
}
