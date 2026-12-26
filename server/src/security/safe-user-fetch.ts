import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import type { RequestOptions } from "node:https";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { isPrivateAddress } from "./address-policy.js";

/**
 * Запрос к адресу, который ввёл пользователь: свой провайдер модели или его картинка.
 *
 * Сервер видит внутреннюю сеть — PostgreSQL, Docker, metadata облака и соседние сервисы.
 * Поэтому адрес пользователя нельзя открывать «как есть»: имя может вести на внутренний IP,
 * а перенаправление — увести туда после успешной проверки. Здесь та же схема, что у
 * `preview/api-upstream.ts` и `web/read-url.ts`:
 *
 * - только http/https, без логина и пароля в адресе;
 * - `localhost`, `localhost.`, `*.local`, `*.internal`, односоставные имена вроде `db`
 *   запрещены до DNS;
 * - имя разрешается один раз, все полученные адреса проверяются через
 *   `security/address-policy.ts` (private, loopback, link-local, metadata, CGNAT и т. д.);
 * - соединение идёт на уже проверенный IP через свой `lookup`, имя в момент соединения
 *   повторно не спрашивается — DNS rebinding не проходит;
 * - перенаправления запрещены: 3xx — ошибка, человек укажет конечный адрес;
 * - при `AI_PROXY_URL` проверяется адрес назначения из `x-ai-proxy-target`, а сам прокси
 *   остаётся внутренним и работает как раньше; перенаправления от прокси тоже запрещены.
 *
 * Функция передаётся только провайдеру пользователя. Модели платформы и её шлюзы ходят через
 * обычный `fetch`: они могут жить на внутреннем адресе, и общий запрет их бы отключил.
 */

export class UnsafeUserUrlError extends Error {
  readonly code = "UNSAFE_USER_URL";
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUserUrlError";
  }
}

export type ResolveUserHost = (hostname: string) => Promise<string[]>;

const BLOCKED_HOSTNAMES = /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home\.arpa|metadata\.google\.internal)$/i;

function normalizeHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
}

async function resolveUserHost(hostname: string): Promise<string[]> {
  return (await lookup(hostname, { all: true, verbatim: true })).map(entry => entry.address);
}

export type CheckedUserUrl = {
  url: URL;
  /** Проверенные адреса, к которым можно подключаться вместо имени. */
  addresses: string[];
};

/**
 * Проверка адреса пользователя до запроса: протокол, имя и все адреса после DNS.
 * Возвращает адреса, которые транспорт должен использовать вместо повторного DNS-запроса.
 */
export async function assertSafeUserUrl(
  raw: string,
  options: { resolve?: ResolveUserHost } = {},
): Promise<CheckedUserUrl> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUserUrlError("Адрес должен быть корректной ссылкой");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeUserUrlError("Поддерживаются только HTTP и HTTPS");
  }
  if (url.username || url.password) {
    throw new UnsafeUserUrlError("Адрес не должен содержать логин и пароль");
  }
  const hostname = normalizeHost(url.hostname);
  if (!hostname) throw new UnsafeUserUrlError("В адресе не указан хост");
  if (BLOCKED_HOSTNAMES.test(hostname)) {
    throw new UnsafeUserUrlError("Локальные и внутренние адреса (" + hostname + ") модели агента запрещены");
  }
  const literal = isIP(hostname);
  if (literal) {
    if (isPrivateAddress(hostname)) {
      throw new UnsafeUserUrlError("Локальные и внутренние адреса (" + hostname + ") модели агента запрещены");
    }
    return { url, addresses: [hostname] };
  }
  // Односоставное имя (`db`, `postgres`, `redis`) — внутренний сервис, а не интернет-домен.
  if (!hostname.includes(".")) {
    throw new UnsafeUserUrlError("Внутренние имена сервисов (" + hostname + ") запрещены: укажите публичный домен");
  }
  let addresses: string[];
  try {
    addresses = await (options.resolve ?? resolveUserHost)(hostname);
  } catch (error) {
    throw new UnsafeUserUrlError("Не удалось разрешить имя " + hostname + ": " + (error instanceof Error ? error.message : String(error)));
  }
  const normalized = addresses.map(normalizeHost).filter(Boolean);
  if (!normalized.length) throw new UnsafeUserUrlError("Имя " + hostname + " не разрешилось ни в один адрес");
  for (const address of normalized) {
    if (isIP(address) === 0) throw new UnsafeUserUrlError("Имя " + hostname + " разрешилось не в IP-адрес");
    if (isPrivateAddress(address)) {
      throw new UnsafeUserUrlError("Имя " + hostname + " указывает на внутренний адрес " + address + " — такой адрес модели агента запрещён");
    }
  }
  return { url, addresses: normalized };
}

export type SafeTransportInit = {
  method: string;
  headers: Record<string, string>;
  body?: Buffer;
  signal?: AbortSignal;
};

/** Транспорт одного запроса. `addresses === null` — соединение по имени с доверенным прокси. */
export type SafeTransport = (url: URL, addresses: string[] | null, init: SafeTransportInit) => Promise<Response>;

export type SafeUserFetchOptions = {
  /** Подмена DNS в тестах. */
  resolve?: ResolveUserHost;
  /** Подмена транспорта в тестах. */
  transport?: SafeTransport;
  /** Окружение для `AI_PROXY_URL`; по умолчанию `process.env`. */
  env?: NodeJS.ProcessEnv;
};

function pinnedLookup(addresses: string[]) {
  return ((hostname: string, options: { all?: boolean; family?: number }, callback: (...args: unknown[]) => void) => {
    const family = options?.family === 6 ? 6 : options?.family === 4 ? 4 : 0;
    const pick = family === 6
      ? addresses.find(value => value.includes(":"))
      : family === 4
        ? addresses.find(value => !value.includes(":"))
        : addresses.find(value => !value.includes(":")) ?? addresses[0];
    if (!pick) {
      callback(Object.assign(new Error("Нет проверенного адреса для " + hostname), { code: "ENOTFOUND" }));
      return;
    }
    const found = pick.includes(":") ? 6 : 4;
    if (options?.all) callback(null, [{ address: pick, family: found }]);
    else callback(null, pick, found);
  }) as never;
}

function decodeBody(response: Readable, encoding: string | string[] | undefined): Readable {
  const value = (Array.isArray(encoding) ? encoding[0] : encoding ?? "").trim().toLowerCase();
  if (!value || value === "identity") return response;
  if (value === "gzip" || value === "x-gzip") return response.pipe(createGunzip());
  if (value === "deflate") return response.pipe(createInflate());
  if (value === "br") return response.pipe(createBrotliDecompress());
  throw new Error("Неизвестное сжатие ответа: " + value);
}

function headerRecord(headers: HeadersInit | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  const list = new Headers(headers);
  list.forEach((value, key) => {
    const name = key.toLowerCase();
    if (name === "host" || name === "connection" || name === "content-length" || name === "transfer-encoding" || name === "accept-encoding") return;
    result[name] = value;
  });
  result["accept-encoding"] = "identity";
  return result;
}

async function bodyBuffer(body: BodyInit | null | undefined): Promise<Buffer | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8");
  if (body instanceof ReadableStream) return Buffer.from(await new Response(body).arrayBuffer());
  throw new TypeError("Тело запроса этого типа не поддерживается");
}

/** Один HTTP-запрос через node:http/https: адрес уже проверен, имя соединения закреплено. */
export const nodeTransport: SafeTransport = (url, addresses, init) => new Promise<Response>((resolve, reject) => {
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  const headers = { ...init.headers };
  if (init.body) headers["content-length"] = String(init.body.length);
  const options = {
    method: init.method,
    headers,
    agent: false,
    ...(addresses ? { lookup: pinnedLookup(addresses), autoSelectFamily: false } : {}),
    ...(init.signal ? { signal: init.signal } : {}),
  } as RequestOptions;
  const request = send(url, options, response => {
    const status = response.statusCode ?? 502;
    const responseHeaders = new Headers();
    for (let index = 0; index < response.rawHeaders.length - 1; index += 2) {
      const name = response.rawHeaders[index];
      const value = response.rawHeaders[index + 1];
      if (!name || value === undefined) continue;
      try { responseHeaders.append(name, value); } catch { /* заголовок не по стандарту — пропускаем */ }
    }
    const noBody = init.method === "HEAD" || status === 204 || status === 205 || status === 304 || (status >= 300 && status < 400);
    if (noBody) {
      response.resume();
      resolve(new Response(null, { status, statusText: response.statusMessage, headers: responseHeaders }));
      return;
    }
    try {
      const stream = decodeBody(response, response.headers["content-encoding"]);
      const body = Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
      resolve(new Response(body, { status, statusText: response.statusMessage, headers: responseHeaders }));
    } catch (error) {
      response.resume();
      reject(error);
    }
  });
  request.on("error", reject);
  if (init.body) request.write(init.body);
  request.end();
});

function requestUrlOf(input: string | URL | Request): URL {
  if (input instanceof URL) return new URL(input.href);
  if (typeof input === "string") return new URL(input);
  return new URL(input.url);
}

/**
 * `fetch` для пользовательских адресов: проверяет адрес, закрепляет IP и запрещает перенаправления.
 * Для доверенного `AI_PROXY_URL` проверяется адрес назначения из заголовка `x-ai-proxy-target`.
 */
export function createSafeUserFetch(options: SafeUserFetchOptions = {}): typeof fetch {
  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = requestUrlOf(input);
    const headers = new Headers(init?.headers);
    const proxyTarget = headers.get("x-ai-proxy-target")?.trim();
    const env = options.env ?? process.env;
    const proxyBase = (env.AI_PROXY_URL ?? "").trim().replace(/\/+$/, "");

    let addresses: string[] | null = null;
    if (proxyTarget) {
      // Адрес назначения ввёл пользователь: проверяем его даже при работе через прокси,
      // потому что имя разрешает уже прокси, а не этот процесс.
      await assertSafeUserUrl(proxyTarget, { resolve: options.resolve });
      let viaConfiguredProxy = false;
      try { viaConfiguredProxy = Boolean(proxyBase) && new URL(proxyBase).origin === url.origin; } catch { viaConfiguredProxy = false; }
      if (!viaConfiguredProxy) {
        // Не наш настроенный прокси — проверяем и сам запрошенный адрес.
        addresses = (await assertSafeUserUrl(url.href, { resolve: options.resolve })).addresses;
      }
    } else {
      addresses = (await assertSafeUserUrl(url.href, { resolve: options.resolve })).addresses;
    }

    const method = (init?.method ?? "GET").toUpperCase();
    const body = await bodyBuffer(init?.body);
    const response = await (options.transport ?? nodeTransport)(url, addresses, {
      method,
      headers: headerRecord(init?.headers),
      ...(body ? { body } : {}),
      ...(init?.signal ? { signal: init.signal } : {}),
    });
    if (response.status >= 300 && response.status < 400) {
      try { await response.body?.cancel(); } catch { /* поток уже закрыт */ }
      throw new UnsafeUserUrlError(
        "Адрес модели ответил перенаправлением (HTTP " + response.status + "). Укажите конечный адрес провайдера без перенаправлений.",
      );
    }
    return response;
  };
  return fetchFn as unknown as typeof fetch;
}

export const safeUserFetch = createSafeUserFetch();
