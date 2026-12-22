import { COOKIE_CONSENT_EVENT, hasAnalyticsConsent, type CookieChoice } from "./cookie-consent";

/**
 * Счётчик Яндекс Метрики (№ 115268965).
 *
 * Почему не готовый `<script>` в `index.html`: у панели строгий CSP без inline-скриптов, а
 * Политика cookie разрешает аналитику только после явного согласия. Поэтому загрузчик живёт
 * здесь: он включается по выбору в cookie-баннере, а до согласия не создаёт ни одного запроса
 * к mc.yandex.ru. На SPA-переходах (`pushState`/`popstate`) просмотры отправляются вручную.
 */
export const METRIKA_COUNTER_ID = 115268965;
const TAG_URL = "https://mc.yandex.ru/metrika/tag.js?id=" + METRIKA_COUNTER_ID;
/** Поля ввода, которые Вебвизор не должен записывать (справка Метрики: класс ym-disable-keys). */
const FORM_FIELDS_SELECTOR =
  'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), textarea';
/** Даём React обновить заголовок страницы после перехода, прежде чем отправить просмотр. */
const HISTORY_DELAY_MS = 150;

type YmFunction = ((...args: unknown[]) => void) & { a?: unknown[][]; l?: number };
type YmWindow = Window & { ym?: YmFunction };

let active = false;
let initialized = false;
let destroyed = false;
let historyPatched = false;
let fieldGuardInstalled = false;
let lastTrackedUrl = "";
let pendingTimer: number | null = null;

function ensureQueue(win: YmWindow): YmFunction {
  if (win.ym) return win.ym;
  const queue = ((...args: unknown[]) => {
    queue.a?.push(args);
  }) as YmFunction;
  queue.a = [];
  queue.l = Date.now();
  win.ym = queue;
  return queue;
}

function loadTag(win: YmWindow): void {
  const doc = win.document;
  if (doc.querySelector('script[src="' + TAG_URL + '"]')) return;
  const script = doc.createElement("script");
  script.async = true;
  script.src = TAG_URL;
  const first = doc.getElementsByTagName("script")[0];
  if (first?.parentNode) first.parentNode.insertBefore(script, first);
  else (doc.head ?? doc.documentElement).appendChild(script);
}

function sendHit(win: YmWindow): void {
  if (!active || typeof win.ym !== "function") return;
  const url = win.location.href;
  if (url === lastTrackedUrl) return;
  lastTrackedUrl = url;
  win.ym(METRIKA_COUNTER_ID, "hit", url, { title: win.document.title });
}

function scheduleHit(win: YmWindow): void {
  if (!active) return;
  if (pendingTimer !== null) win.clearTimeout(pendingTimer);
  pendingTimer = win.setTimeout(() => {
    pendingTimer = null;
    sendHit(win);
  }, HISTORY_DELAY_MS);
}

/** Переходы внутри приложения меняют адрес через History API, поэтому перехватываем их. */
function patchHistory(win: YmWindow): void {
  if (historyPatched) return;
  historyPatched = true;
  const originalPush = win.history.pushState.bind(win.history);
  const originalReplace = win.history.replaceState.bind(win.history);
  const wrappedPush: History["pushState"] = (data, unused, url) => {
    originalPush(data, unused, url);
    scheduleHit(win);
  };
  const wrappedReplace: History["replaceState"] = (data, unused, url) => {
    originalReplace(data, unused, url);
    scheduleHit(win);
  };
  win.history.pushState = wrappedPush;
  win.history.replaceState = wrappedReplace;
  win.addEventListener("popstate", () => scheduleHit(win));
}

function markFields(root: ParentNode): void {
  for (const element of root.querySelectorAll(FORM_FIELDS_SELECTOR)) {
    if (!element.classList.contains("ym-disable-keys")) element.classList.add("ym-disable-keys");
  }
}

/**
 * Вебвизор включён, поэтому поля ввода закрыты от записи: содержимое форм (e-mail, пароли,
 * текст обращений) не попадает в записи визитов. Наблюдатель ловит поля, которые React
 * добавляет после загрузки страницы.
 */
function installFieldGuard(win: YmWindow): void {
  const doc = win.document;
  if (fieldGuardInstalled || !doc.body) return;
  fieldGuardInstalled = true;
  markFields(doc);
  const observer = new MutationObserver((records: MutationRecord[]) => {
    for (const record of records) {
      if (record.type === "attributes") {
        const target = record.target as Element;
        if (target.matches?.(FORM_FIELDS_SELECTOR) && !target.classList.contains("ym-disable-keys")) {
          target.classList.add("ym-disable-keys");
        }
        continue;
      }
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(FORM_FIELDS_SELECTOR) && !node.classList.contains("ym-disable-keys")) {
          node.classList.add("ym-disable-keys");
        }
        markFields(node);
      }
    }
  });
  observer.observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
}

function clearMetrikaCookies(win: YmWindow): void {
  const names = win.document.cookie
    .split(";")
    .map(part => part.trim().split("=")[0] ?? "")
    .filter(name => name.startsWith("_ym_"));
  if (names.length === 0) return;
  const domains = ["", win.location.hostname, "." + win.location.hostname, ".nestdev.ru"];
  for (const name of names) {
    for (const domain of new Set(domains)) {
      win.document.cookie =
        name + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/" + (domain ? "; domain=" + domain : "");
    }
  }
}

export function startMetrika(): void {
  if (typeof window === "undefined" || active) return;
  const win = window as YmWindow;
  active = true;
  const ym = ensureQueue(win);
  loadTag(win);
  if (!initialized || destroyed) {
    ym(METRIKA_COUNTER_ID, "init", {
      defer: true,
      ssr: true,
      webvisor: true,
      clickmap: true,
      ecommerce: "dataLayer",
      referrer: win.document.referrer,
      url: win.location.href,
      accurateTrackBounce: true,
      trackLinks: true,
    });
    initialized = true;
    destroyed = false;
  }
  patchHistory(win);
  installFieldGuard(win);
  lastTrackedUrl = "";
  sendHit(win);
}

export function stopMetrika(): void {
  if (typeof window === "undefined" || !active) return;
  const win = window as YmWindow;
  active = false;
  if (pendingTimer !== null) {
    win.clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  try {
    win.ym?.(METRIKA_COUNTER_ID, "destruct");
  } catch {
    // Счётчик мог не успеть загрузиться: согласие всё равно должно сниматься без ошибки.
  }
  destroyed = true;
  lastTrackedUrl = "";
  clearMetrikaCookies(win);
}

/** Идентификаторы целей (целевых событий), которые нужно создать в интерфейсе Метрики. */
export type MetrikaGoal =
  | "signup"
  | "login"
  | "project_created"
  | "site_published"
  | "checkout_started"
  | "payment_success";

export type MetrikaGoalParams = { order_price?: number; currency?: string };

/**
 * Достижение цели. Пока аналитика выключена (нет согласия или счётчик остановлен), вызов
 * ничего не отправляет: цели — часть аналитики и не должны уходить до согласия.
 */
export function reachGoal(goal: MetrikaGoal, params?: MetrikaGoalParams, callback?: () => void): void {
  if (typeof window === "undefined" || !active) {
    callback?.();
    return;
  }
  const win = window as YmWindow;
  if (typeof win.ym !== "function") {
    callback?.();
    return;
  }
  if (callback) win.ym(METRIKA_COUNTER_ID, "reachGoal", goal, params ?? {}, callback);
  else if (params) win.ym(METRIKA_COUNTER_ID, "reachGoal", goal, params);
  else win.ym(METRIKA_COUNTER_ID, "reachGoal", goal);
}

/**
 * Цель перед переходом на платёжную страницу: ждёт отправки данных (но не дольше 600 мс —
 * оплата не должна зависеть от аналитики), затем уводит браузер по адресу.
 */
export function reachGoalAndRedirect(goal: MetrikaGoal, url: string, params?: MetrikaGoalParams): void {
  if (typeof window === "undefined") return;
  const win = window as YmWindow;
  if (!active || typeof win.ym !== "function") {
    win.location.assign(url);
    return;
  }
  let redirected = false;
  const go = () => {
    if (redirected) return;
    redirected = true;
    win.location.assign(url);
  };
  win.setTimeout(go, 600);
  win.ym(METRIKA_COUNTER_ID, "reachGoal", goal, params ?? {}, go);
}

/** Оплата подтверждена сервером: цель с суммой, чтобы Директ и Метрика считали доход. */
export function trackPaymentSuccess(amount: number, currency = "RUB"): void {
  const value = Math.round(amount * 100) / 100;
  if (!Number.isFinite(value) || value <= 0) return;
  reachGoal("payment_success", { order_price: value, currency });
}

/** Подписывается на выбор cookie и возвращает функцию отписки (для useEffect). */
export function startMetrikaWithConsent(): () => void {
  if (typeof window === "undefined") return () => {};
  const apply = (analytics: boolean) => {
    if (analytics) startMetrika();
    else stopMetrika();
  };
  apply(hasAnalyticsConsent());
  const onConsent = (event: Event) => {
    const detail = (event as CustomEvent<Partial<CookieChoice>>).detail;
    apply(detail?.analytics === true);
  };
  window.addEventListener(COOKIE_CONSENT_EVENT, onConsent);
  return () => window.removeEventListener(COOKIE_CONSENT_EVENT, onConsent);
}
