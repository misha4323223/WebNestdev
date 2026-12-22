import { COOKIE_CONSENT_EVENT, hasAnalyticsConsent, type CookieChoice } from "./cookie-consent";

/**
 * Пиксель VK Рекламы (№ 49431843).
 *
 * Как и счётчик Метрики, загружается только после согласия на аналитические cookie и
 * выключается при отзыве. Базовый код VK не вставлен в `index.html`: строгий CSP запрещает
 * inline-скрипты, а Политика cookie не разрешает аналитику до выбора посетителя. На
 * SPA-переходах просмотры страниц отправляются вручную через `_tmr.push({ type: "pageView" })`.
 */
export const VK_PIXEL_ID = "49431843";
const SCRIPT_URL = "https://top-fwz1.mail.ru/js/code.js";
const SCRIPT_ID = "tmr-code";
/** Даём React обновить заголовок страницы после перехода, прежде чем отправить просмотр. */
const HISTORY_DELAY_MS = 150;

type TmrRecord = Record<string, unknown>;
type TmrQueue = { push: (record: TmrRecord) => unknown };
type TmrWindow = Window & { _tmr?: TmrQueue };

let active = false;
let historyPatched = false;
let lastTrackedUrl = "";
let pendingTimer: number | null = null;

function pushTmr(win: TmrWindow, record: TmrRecord): void {
  if (!win._tmr) {
    const list: TmrRecord[] = [];
    win._tmr = list;
    list.push(record);
    return;
  }
  win._tmr.push(record);
}

function loadScript(win: TmrWindow): void {
  const doc = win.document;
  if (doc.getElementById(SCRIPT_ID) || doc.querySelector('script[src="' + SCRIPT_URL + '"]')) return;
  const script = doc.createElement("script");
  script.id = SCRIPT_ID;
  script.async = true;
  script.src = SCRIPT_URL;
  const first = doc.getElementsByTagName("script")[0];
  if (first?.parentNode) first.parentNode.insertBefore(script, first);
  else (doc.head ?? doc.documentElement).appendChild(script);
}

function sendPageView(win: TmrWindow): void {
  if (!active) return;
  const url = win.location.href;
  if (url === lastTrackedUrl) return;
  lastTrackedUrl = url;
  pushTmr(win, { id: VK_PIXEL_ID, type: "pageView", url });
}

function schedulePageView(win: TmrWindow): void {
  if (!active) return;
  if (pendingTimer !== null) win.clearTimeout(pendingTimer);
  pendingTimer = win.setTimeout(() => {
    pendingTimer = null;
    sendPageView(win);
  }, HISTORY_DELAY_MS);
}

/** Переходы внутри приложения меняют адрес через History API — шлём просмотр на каждый новый адрес. */
function patchHistory(win: TmrWindow): void {
  if (historyPatched) return;
  historyPatched = true;
  const originalPush = win.history.pushState.bind(win.history);
  const originalReplace = win.history.replaceState.bind(win.history);
  win.history.pushState = (data, unused, url) => {
    originalPush(data, unused, url);
    schedulePageView(win);
  };
  win.history.replaceState = (data, unused, url) => {
    originalReplace(data, unused, url);
    schedulePageView(win);
  };
  win.addEventListener("popstate", () => schedulePageView(win));
}

function clearVkCookies(win: TmrWindow): void {
  const names = win.document.cookie
    .split(";")
    .map(part => part.trim().split("=")[0] ?? "")
    .filter(name => name.startsWith("tmr_") || name === "_tmr" || name === "VID");
  if (names.length === 0) return;
  const domains = ["", win.location.hostname, "." + win.location.hostname, ".nestdev.ru"];
  for (const name of names) {
    for (const domain of new Set(domains)) {
      win.document.cookie =
        name + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/" + (domain ? "; domain=" + domain : "");
    }
  }
}

export function startVkPixel(): void {
  if (typeof window === "undefined" || active) return;
  const win = window as TmrWindow;
  active = true;
  pushTmr(win, { id: VK_PIXEL_ID, type: "pageView", start: Date.now() });
  lastTrackedUrl = win.location.href;
  loadScript(win);
  patchHistory(win);
}

export function stopVkPixel(): void {
  if (typeof window === "undefined" || !active) return;
  const win = window as TmrWindow;
  active = false;
  if (pendingTimer !== null) {
    win.clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  lastTrackedUrl = "";
  clearVkCookies(win);
}

/** Цель для VK Рекламы; сумма оплаты передаётся в `value`, чтобы кабинет считал доход. */
export function sendVkGoal(goal: string, value?: number): void {
  if (typeof window === "undefined" || !active || !goal) return;
  const win = window as TmrWindow;
  const record: TmrRecord = { id: VK_PIXEL_ID, type: "reachGoal", goal };
  if (value !== undefined && Number.isFinite(value) && value > 0) record.value = Math.round(value * 100) / 100;
  pushTmr(win, record);
}

/** Подписывается на выбор cookie и возвращает функцию отписки (для useEffect). */
export function startVkPixelWithConsent(): () => void {
  if (typeof window === "undefined") return () => {};
  const apply = (analytics: boolean) => {
    if (analytics) startVkPixel();
    else stopVkPixel();
  };
  apply(hasAnalyticsConsent());
  const onConsent = (event: Event) => {
    const detail = (event as CustomEvent<Partial<CookieChoice>>).detail;
    apply(detail?.analytics === true);
  };
  window.addEventListener(COOKIE_CONSENT_EVENT, onConsent);
  return () => window.removeEventListener(COOKIE_CONSENT_EVENT, onConsent);
}
