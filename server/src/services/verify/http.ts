/**
 * Общие помощники проверки ключей: таймаут, разбор ответа, защита от внутренних адресов.
 * Вынесены из `verify.ts`, чтобы проверки новых сервисов жили отдельными небольшими модулями,
 * а не разрастались в одном файле.
 */

export const TIMEOUT_MS = 15_000;
export const MAX_DETAIL = 300;

export type FetchLike = typeof fetch;

export type ServiceVerifyDeps = {
  fetch?: FetchLike;
};

function detail(text: string) {
  return text.replace(/\s+/g, " ").trim().slice(0, MAX_DETAIL);
}

export async function request(url: string, init: RequestInit, label: string, deps: ServiceVerifyDeps) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await (deps.fetch ?? fetch)(url, { ...init, signal: controller.signal });
    const text = await response.text();
    return { ok: response.ok, status: response.status, text };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error(label + " не ответил: превышено время ожидания");
    throw new Error("Нет ответа от " + label + ": " + (error instanceof Error ? error.message : String(error)));
  } finally {
    clearTimeout(timer);
  }
}

export function asJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(label + " вернул не JSON: " + detail(text));
  }
}

export function fail(label: string, status: number, text: string) {
  const body = text.trim().startsWith("<") ? "сервис ответил страницей вместо JSON — вероятно, ключ отклонён шлюзом" : detail(text);
  return new Error(label + " отклонил ключ (HTTP " + status + "): " + (body || "пустой ответ"));
}

/**
 * Адрес, который ввёл пользователь, уходит с нашего сервера. Пускаем только https и только
 * публичные имена: иначе этот же механизм стал бы способом постучаться во внутреннюю сеть.
 */
export function assertPublicHttpsUrl(raw: string, label: string) {
  let url: URL;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new Error(label + ": нужен адрес вида https://example.com");
  }
  if (url.protocol !== "https:") throw new Error(label + ": адрес должен начинаться с https://");
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".home")) {
    throw new Error(label + ": внутренние адреса запрещены");
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith("[") || host.includes(":")) {
    throw new Error(label + ": укажите домен, а не IP-адрес");
  }
  if (!host.includes(".")) throw new Error(label + ": укажите полный адрес аккаунта");
  return url.origin + url.pathname.replace(/\/+$/, "");
}

export { detail };
