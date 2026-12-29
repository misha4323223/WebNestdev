import { apiUrl } from "../../lib/api";

/**
 * Метка посетителя главной страницы.
 *
 * Браузер хранит случайный id в cookie и localStorage. При первом заходе на главную страница
 * один раз отправляет его на сервер: сервер записывает посетителя и шлёт push в админку.
 * Повторный заход, обновление и переходы по сайту отметку не повторяют.
 */

const COOKIE_NAME = "nd_visitor";
const STORAGE_KEY = "nestdev_landing_visitor";
const MAX_AGE_SECONDS = 365 * 24 * 60 * 60;
const BOT_RE = /bot|crawler|spider|slurp|yandex|googlebot|bingbot|duckduckbot|baiduspider|headless|lighthouse|prerender|pagespeed/i;

let reported = false;

function readCookie(name: string): string {
  const prefix = name + "=";
  for (const part of document.cookie.split(";")) {
    const item = part.trim();
    if (item.startsWith(prefix)) return decodeURIComponent(item.slice(prefix.length));
  }
  return "";
}

function readStoredId(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function hasFlag(): boolean {
  return Boolean(readCookie(COOKIE_NAME) || readStoredId());
}

function newVisitorId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

function rememberVisitor(id: string) {
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Хранилище может быть недоступно (приватный режим) — остаётся cookie.
  }
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = COOKIE_NAME + "=" + encodeURIComponent(id) + "; Max-Age=" + MAX_AGE_SECONDS + "; Path=/; SameSite=Lax" + secure;
}

export async function reportLandingVisit(): Promise<void> {
  if (reported || typeof window === "undefined") return;
  if (BOT_RE.test(navigator.userAgent || "")) return;
  if (hasFlag()) return;
  reported = true;
  const visitorId = newVisitorId();
  try {
    const response = await fetch(apiUrl("/api/landing/visit"), {
      method: "POST",
      credentials: "same-origin",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        visitorId,
        path: window.location.pathname.slice(0, 200) || "/",
        referrer: (document.referrer || "").slice(0, 500),
        locale: (document.documentElement.lang || "").slice(0, 10),
      }),
    });
    if (response.ok) rememberVisitor(visitorId);
    else reported = false;
  } catch {
    reported = false;
  }
}
