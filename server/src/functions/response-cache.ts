import type { FunctionCachePolicy, FunctionCacheSetting } from "./manifest.js";
import type { FunctionResponse } from "./invoke.js";

/**
 * Ответный кеш двери функций.
 *
 * Явный `cache.ttlSeconds` в `nestdev.functions.json` задаёт свой TTL, `cache: false`
 * выключает кеш. Без поля платформа кеширует только публичные read-only функции (только
 * методы GET/HEAD) на короткий TTL по умолчанию: заказы, корзина, вход и платёжные запросы
 * не должны получить чужой ответ. Запросы с cookie, Authorization, токенами или Range
 * обходят кеш.
 *
 * Кеш живёт в памяти процесса. На двух нодах у каждой свой экземпляр; после публикации,
 * отката и успешной записи через API сайта локальный кеш очищается, а другим нодам уходит
 * `pg_notify`. TTL остаётся страховкой на случай пропущенного уведомления.
 */

export const DEFAULT_FUNCTION_CACHE_TTL_SECONDS = 15;

export type FunctionResponseCacheOptions = {
  enabled: boolean;
  maxEntries: number;
  maxBytes: number;
  defaultTtlSeconds: number;
};

type CacheEntry = {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  expiresAt: number;
  bytes: number;
};

export type FunctionResponseCacheStats = {
  entries: number;
  bytes: number;
  inflight: number;
};

function positiveInt(value: string | undefined, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

export function functionResponseCacheOptions(env: NodeJS.ProcessEnv = process.env): FunctionResponseCacheOptions {
  const disabled = (env.FUNCTIONS_CACHE_ENABLED ?? "").trim().toLowerCase();
  const defaultTtl = Number(env.FUNCTIONS_CACHE_DEFAULT_TTL_SECONDS);
  return {
    enabled: disabled !== "0" && disabled !== "false" && disabled !== "off" && disabled !== "no",
    maxEntries: positiveInt(env.FUNCTIONS_CACHE_MAX_ENTRIES, 512, 1, 10_000),
    maxBytes: positiveInt(env.FUNCTIONS_CACHE_MAX_BYTES, 16 * 1024 * 1024, 1, 256 * 1024 * 1024),
    defaultTtlSeconds: Number.isInteger(defaultTtl) && defaultTtl >= 0 && defaultTtl <= 86_400
      ? defaultTtl
      : DEFAULT_FUNCTION_CACHE_TTL_SECONDS,
  };
}

/**
 * Один ключ на сайт, релиз, функцию, метод, точный query и базовое согласование контента.
 * `Accept`/`Accept-Language` включены, чтобы публичная функция не отдала JSON вместо HTML
 * или русский ответ англоязычному запросу. Остальные заголовки кеш не различает: политика
 * `cache` — обещание функции, что ответ публичный и не зависит от пользователя.
 */
export function functionCacheKey(input: {
  siteId: string;
  releaseId: string;
  functionName: string;
  method: string;
  path: string;
  search: string;
  accept?: string;
  acceptLanguage?: string;
}) {
  return [
    input.siteId,
    input.releaseId,
    input.functionName,
    input.method,
    input.path,
    input.search,
    input.accept ?? "",
    input.acceptLanguage ?? "",
  ].join("\0");
}

/** Cookie и Authorization делают ответ потенциально персональным: такой запрос не кешируем. */
export function requestAllowsResponseCache(headers: { authorization?: string | string[]; cookie?: string | string[] }) {
  return !headers.authorization && !headers.cookie;
}

/** Запрос с токеном, ключом или сессией в заголовке тоже не должен попасть в общий кеш. */
export function requestHasCredentialHeaders(headers: Record<string, string | string[] | undefined>) {
  return Object.keys(headers).some(raw => {
    const name = raw.toLowerCase();
    if (name === "authorization" || name === "proxy-authorization" || name === "cookie") return true;
    return /(token|secret|session|api[-_]?key)/i.test(name);
  });
}

/**
 * Решает, кешировать ли этот запрос.
 *
 * Явная политика из манифеста действует для GET/HEAD без cookie и Authorization. Без неё
 * кешируются только функции, у которых все методы — GET/HEAD, и только запросы без любых
 * заголовков с учётными данными. `cache: false` выключает кеш полностью, `Range` всегда
 * идёт мимо кеша.
 */
export type ResolvedFunctionCachePolicy = FunctionCachePolicy & {
  /** Для кеша по умолчанию запрет no-store от шаблона не мешает сохранить публичный ответ. */
  allowNoStore?: boolean;
};

export function functionCachePolicyForRequest(input: {
  cache?: FunctionCacheSetting;
  methods: readonly string[];
  requestMethod: string;
  headers: Record<string, string | string[] | undefined>;
  defaultTtlSeconds: number;
}): ResolvedFunctionCachePolicy | null {
  if (input.requestMethod !== "GET" && input.requestMethod !== "HEAD") return null;
  if (input.headers.range !== undefined) return null;
  if (input.cache === false) return null;
  if (input.cache) return requestAllowsResponseCache(input.headers) ? input.cache : null;
  if (input.defaultTtlSeconds <= 0) return null;
  if (!input.methods.every(method => method === "GET" || method === "HEAD")) return null;
  if (requestHasCredentialHeaders(input.headers)) return null;
  return { ttlSeconds: input.defaultTtlSeconds, allowNoStore: true };
}

export class FunctionResponseCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<FunctionResponse>>();
  private bytes = 0;
  private readonly options: FunctionResponseCacheOptions;

  constructor(options: FunctionResponseCacheOptions = functionResponseCacheOptions()) {
    this.options = options;
  }

  get enabled() {
    return this.options.enabled;
  }

  get defaultTtlSeconds() {
    return this.options.defaultTtlSeconds;
  }

  lookup(key: string, now = Date.now()): FunctionResponse | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.remove(key);
      return null;
    }
    // Map хранит порядок вставки: свежий вход переносим в конец, чтобы вытеснялся старый.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return {
      status: entry.status,
      headers: { ...entry.headers },
      body: entry.body,
    };
  }

  store(
    key: string,
    response: FunctionResponse,
    ttlSeconds: number,
    now = Date.now(),
    options: { allowNoStore?: boolean } = {},
  ): boolean {
    if (!this.options.enabled || ttlSeconds <= 0) return false;
    // Не кешируем ошибки, задания и персональные ответы. 2xx — только успешный публичный ответ.
    if (response.status < 200 || response.status >= 300) return false;
    if (response.jobs?.length) return false;
    if (Object.keys(response.headers).some(name => name.toLowerCase() === "set-cookie")) return false;
    const control = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "cache-control")?.[1] ?? "";
    // `private` и `no-store` из манифеста-политики уважаем всегда. Для платформенного кеша
    // read-only функций `no-store` от шаблона не мешает: ответ уже проверен на отсутствие
    // cookie/токенов, а свежесть обеспечивают TTL и сброс после записи через API сайта.
    if (/private/i.test(control) || (!options.allowNoStore && /no-store/i.test(control))) return false;
    if (Object.entries(response.headers).some(([name, value]) => name.toLowerCase() === "vary" && value.trim() === "*")) return false;
    const bytes = response.body.byteLength;
    if (bytes > this.options.maxBytes) return false;

    const previous = this.entries.get(key);
    if (previous) this.remove(key);
    this.entries.set(key, {
      status: response.status,
      headers: { ...response.headers },
      body: response.body,
      expiresAt: now + ttlSeconds * 1_000,
      bytes,
    });
    this.bytes += bytes;
    this.evict(now);
    return true;
  }

  /**
   * Один вызов на одинаковый ключ. Пока первый запрос выполняет контейнер, остальные ждут
   * его результат и не занимают второй слот. Ошибка не запоминается: следующий запрос снова
   * попробует выполнить функцию.
   */
  async load(key: string, loader: () => Promise<FunctionResponse>): Promise<FunctionResponse> {
    const running = this.inflight.get(key);
    if (running) return running;
    const promise = loader().finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, promise);
    return promise;
  }

  clearSite(siteId: string) {
    const prefix = siteId + "\0";
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) this.remove(key);
    }
  }

  clear() {
    this.entries.clear();
    this.bytes = 0;
  }

  stats(): FunctionResponseCacheStats {
    return { entries: this.entries.size, bytes: this.bytes, inflight: this.inflight.size };
  }

  private remove(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.bytes = Math.max(0, this.bytes - entry.bytes);
  }

  private evict(now: number) {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.remove(key);
    }
    while (this.entries.size > this.options.maxEntries || this.bytes > this.options.maxBytes) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.remove(oldest);
    }
  }
}

export const functionResponseCache = new FunctionResponseCache();

/** Тестам нужен чистый экземпляр; production сбрасывает кеш только перезапуском. */
export function resetFunctionResponseCacheForTests() {
  functionResponseCache.clear();
}
