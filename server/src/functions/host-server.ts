import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import path from "node:path";
import { hostingApiHost, hostingPublicDomain } from "../hosting/config.js";
import { getDomainByHostname } from "../hosting/domain-store.js";
import { hostingFunctionDir, hostingFunctionsDir } from "../hosting/paths.js";
import { isHostingSlug } from "../hosting/slug.js";
import { getSite, getSiteBySlug } from "../hosting/site-store.js";
import { HostingError } from "../hosting/types.js";
import { enqueueBackgroundJobs } from "../hosting/background-jobs.js";
import { FunctionInvokeError, type BackgroundJobRequest, type FunctionRequest } from "./invoke.js";
import { invokeSiteFunction, resolveFunctionExecutor } from "./cloud/executor.js";
import { readReleaseManifest } from "./release-manifest.js";
import { projectFunctionEnv } from "./runtime-env.js";
import { functionLimiter, FunctionCapacityError } from "./function-limiter.js";
import { checkFunctionsApiRateLimit, describeFunctionsApiRateLimit } from "./api-rate-limit.js";
import { localBudget, localBudgetKey, localBudgetOptions } from "./local-budget.js";
import { requestGate, RequestGateError } from "./request-gate.js";
import { checkFunctionsSharedBudget, describeFunctionsSharedBudget } from "./shared-budget.js";
import { functionMetrics } from "./metrics.js";
import { trustProxyOption } from "../security/client-ip.js";
import type { RateLimitVerdict } from "../storage/rate-limit-store.js";
import { functionCacheKey, functionCachePolicyForRequest, functionResponseCache } from "./response-cache.js";
import { invalidateFunctionCache } from "./cache-invalidation.js";
import type { FunctionReleaseManifest } from "./build.js";

/**
 * Публичная дверь serverless-функций.
 *
 * Caddy отправляет сюда только `/api/*` опубликованного сайта. Дверь по Host находит сайт
 * и активный релиз, читает `.functions/manifest.json` и вызывает ровно одну функцию.
 * Статический `index.html` сюда не попадает и не подменяет отсутствующий API: нет функции —
 * честный JSON 404.
 */

export type FunctionsHostDeps = {
  getSiteBySlug: typeof getSiteBySlug;
  getSite: typeof getSite;
  getDomainByHostname: typeof getDomainByHostname;
  readManifest: (file: string) => Promise<FunctionReleaseManifest | null>;
  /** Вызов функции: по умолчанию диспетчер local/cloud (executor.ts). */
  invoke: typeof invokeSiteFunction;
  /** Выбранный исполнитель для сайта и релиза; облачный вызов не занимает слот Docker. */
  resolveExecutor?: (input: { siteId: string; slug: string; releaseId: string }) => Promise<"local" | "cloud">;
  secrets: (projectId: string) => Promise<Record<string, string>>;
  /** Ставит задания из ответа функции в очередь до отправки ответа клиенту. */
  enqueueJobs?: (input: { site: NonNullable<Awaited<ReturnType<typeof getSiteBySlug>>>; requests: BackgroundJobRequest[] }) => Promise<unknown>;
  /** Слот на одновременное выполнение функций; возвращённую функцию вызывают в finally. */
  acquireSlot?: (siteId: string) => Promise<() => void>;
  /** Частота запросов к API-хосту; подменяется в тестах, чтобы не трогать хранилище. */
  apiRateLimit?: (siteId: string, ip: string) => Promise<RateLimitVerdict>;
  /** Общий in-flight слот ноды; подменяется в тестах. */
  acquireRequest?: () => Promise<() => void>;
  /** Общие окна на сайт/аккаунт в PostgreSQL; подменяются в тестах. */
  sharedBudget?: (input: { siteId: string; userId: string }) => Promise<RateLimitVerdict>;
  /** Сброс кеша сайта после успешной записи через API; подменяется в тестах. */
  invalidateCache?: (siteId: string) => Promise<unknown>;
};

const defaultDeps: FunctionsHostDeps = {
  getSiteBySlug,
  getSite,
  getDomainByHostname,
  readManifest: readReleaseManifest,
  invoke: invokeSiteFunction,
  resolveExecutor: async input => (await resolveFunctionExecutor(input)).mode,
  secrets: projectFunctionEnv,
  enqueueJobs: enqueueBackgroundJobs,
  acquireSlot: siteId => functionLimiter.acquire(siteId),
  apiRateLimit: (siteId, ip) => checkFunctionsApiRateLimit(siteId, ip),
  acquireRequest: () => requestGate.acquire(),
  sharedBudget: input => checkFunctionsSharedBudget(input),
  invalidateCache: siteId => invalidateFunctionCache(siteId),
};

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function requestHost(request: FastifyRequest) {
  const raw = String(request.headers.host ?? "").trim().toLowerCase();
  return raw.replace(/:\d+$/, "").replace(/\.$/, "");
}

/**
 * `api.<домен>/<slug>/api/...` — отдельная дверь для POST в обход CDN. Хост проверяется
 * точным сравнением с настройкой, а slug — регуляркой; Host из запроса не становится
 * путём к чужому сайту. Caddy передаёт путь как есть, поэтому префикс снимаем здесь.
 */
function apiTarget(hostname: string, pathname: string) {
  const apiHost = hostingApiHost();
  if (!apiHost || hostname !== apiHost) return null;
  const parts = pathname.split("/");
  const slug = parts[1] ?? "";
  if (parts[2] !== "api" || !isHostingSlug(slug)) return null;
  return { slug, pathname: "/api/" + parts.slice(3).join("/") };
}

/** Normalized origins from the platform allowlist (WEBNESTDEV_ALLOWED_ORIGINS). */
function platformOrigins() {
  return (process.env.WEBNESTDEV_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map(value => {
      const trimmed = value.trim();
      if (!trimmed) return "";
      try {
        return new URL(trimmed).origin;
      } catch {
        return "";
      }
    })
    .filter(Boolean);
}

function originOf(value: string | undefined) {
  if (!value) return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed === "null") return "";
  try {
    return new URL(trimmed).origin;
  } catch {
    return "";
  }
}

function appendVary(reply: FastifyReply, value: string) {
  const current = reply.getHeader("vary");
  const text = Array.isArray(current) ? current.join(", ") : String(current ?? "");
  const parts = text.split(",").map(item => item.trim()).filter(Boolean);
  if (!parts.some(item => item.toLowerCase() === value.toLowerCase())) parts.push(value);
  reply.header("vary", parts.join(", "));
}

/** Site id that owns the origin: either a platform hosting subdomain or a custom domain. */
async function originSiteId(origin: string, deps: FunctionsHostDeps): Promise<string | null> {
  let host = "";
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
  try {
    const domain = hostingPublicDomain();
    if (host.endsWith("." + domain)) {
      const slug = host.slice(0, -domain.length - 1);
      if (!isHostingSlug(slug)) return null;
      return (await deps.getSiteBySlug(slug))?.id ?? null;
    }
  } catch {
    return null;
  }
  const custom = await deps.getDomainByHostname(host).catch(() => null);
  return custom?.siteId ?? null;
}

/**
 * CORS for the functions API host. Only the platform origins from
 * WEBNESTDEV_ALLOWED_ORIGINS and the site's own public/custom domains receive
 * Access-Control-Allow-Origin. The old `*` let any website call a site's
 * function API cross-origin from its visitors' browsers.
 */
async function apiCors(reply: FastifyReply, request: FastifyRequest, deps: FunctionsHostDeps) {
  appendVary(reply, "Origin");
  const origin = originOf(request.headers.origin);
  if (!origin) return false;
  let allowed = platformOrigins().includes(origin);
  if (!allowed) {
    const hostname = requestHost(request);
    const apiHost = hostingApiHost();
    if (apiHost && hostname === apiHost) {
      const url = new URL(request.raw.url ?? "/", "http://site.local");
      const target = apiTarget(hostname, url.pathname);
      if (target) {
        const [targetSite, originSite] = await Promise.all([
          deps.getSiteBySlug(target.slug).catch(() => null),
          originSiteId(origin, deps),
        ]);
        allowed = Boolean(targetSite && originSite && targetSite.id === originSite);
      }
    }
  }
  if (allowed) {
    reply.header("access-control-allow-origin", origin);
    reply.header("access-control-allow-methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
    const requested = request.headers["access-control-request-headers"];
    reply.header(
      "access-control-allow-headers",
      typeof requested === "string" && requested.trim() ? requested : "content-type, authorization",
    );
    reply.header("access-control-expose-headers", "x-function-cache, retry-after");
    reply.header("access-control-max-age", "600");
  }
  return allowed;
}

async function resolveSite(hostname: string, deps: FunctionsHostDeps) {
  const domain = hostingPublicDomain();
  if (hostname.endsWith("." + domain)) {
    const slug = hostname.slice(0, -domain.length - 1);
    if (!isHostingSlug(slug)) return null;
    return deps.getSiteBySlug(slug);
  }
  const custom = await deps.getDomainByHostname(hostname);
  if (!custom) return null;
  return deps.getSite(custom.siteId);
}

/** Повторяющиеся параметры склеиваются через запятую: фильтры вида `sizes=S,M` остаются строками. */
function queryParams(url: URL) {
  const query: Record<string, string> = {};
  for (const [key, value] of url.searchParams) {
    query[key] = query[key] === undefined ? value : query[key] + "," + value;
  }
  return query;
}

function publicHeaders(headers: Record<string, string>) {
  return {
    ...headers,
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
  };
}

function sendError(reply: FastifyReply, status: number, message: string, extra: Record<string, unknown> = {}) {
  return reply.code(status).send({ error: message, ...extra });
}

function sendRateLimited(reply: FastifyReply, retryAfter: number, message = "Слишком много запросов") {
  reply.header("retry-after", String(retryAfter));
  return sendError(reply, 429, message, { code: "RATE_LIMITED" });
}

function clip(value: string, max = 1_000) {
  return value.length > max ? value.slice(0, max) + "…" : value;
}

/**
 * Дверь работает с `logger: false`, поэтому `request.log` никуда не пишет. Ошибки функций
 * выводим напрямую в stdout/stderr процесса: иначе `invokeFailed` виден в метриках, а причина
 * в `docker logs` отсутствует. Значения секретов сюда не попадают — invoke.ts уже вычистил их
 * из текста ошибки, а тело запроса и заголовки мы не логируем.
 */
function logFunctionEvent(
  level: "warn" | "error",
  event: string,
  fields: Record<string, string | number> = {},
  error?: unknown,
) {
  const details = Object.entries(fields)
    .map(([key, value]) => key + "=" + JSON.stringify(String(value)))
    .join(" ");
  const line = "[functions] " + event + (details ? " " + details : "");
  if (level === "warn") {
    console.warn(line);
    return;
  }
  const stack = error instanceof Error ? error.stack || error.message : String(error ?? "");
  console.error(line + (stack ? "\n" + clip(stack, 4_000) : ""));
}

export function createFunctionsHostServer(deps: FunctionsHostDeps = defaultDeps): FastifyInstance {
  const budgetOptions = localBudgetOptions();
  const heldGates = new WeakMap<FastifyRequest, () => void>();
  const app = Fastify({
    bodyLimit: 1024 * 1024,
    logger: false,
    // Запрос приходит от Caddy: без trustProxy `request.ip` был бы одним адресом контейнера
    // для всех посетителей, и лимит API-двери считался бы на весь сайт сразу.
    trustProxy: trustProxyOption(),
  });

  // Функция получает тело байтами в исходном виде, а не разобранным JSON: иначе
  // `application/json` ушёл бы в стандартный парсер Fastify, и обработчик увидел бы пустое тело.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: 1024 * 1024 }, (_request, body, done) => {
    done(null, body);
  });

  app.addHook("onRequest", async (request, reply) => {
    // Preflight не занимает слот: это короткий ответ браузеру, а не работа функции.
    if (request.method === "OPTIONS" || !deps.acquireRequest) return;
    try {
      heldGates.set(request, await deps.acquireRequest());
    } catch (error) {
      if (requestHost(request) === hostingApiHost()) await apiCors(reply, request, deps);
      if (error instanceof RequestGateError) {
        reply.header("retry-after", "1");
        return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      }
      logFunctionEvent("error", "request gate failed", {}, error);
      reply.header("retry-after", "1");
      return reply.code(503).send({ error: "Сервер временно перегружен", code: "API_BUSY" });
    }
  });

  app.addHook("onResponse", async request => {
    heldGates.get(request)?.();
    heldGates.delete(request);
  });

  app.all("/*", async (request, reply) => {
    const hostname = requestHost(request);
    if (!hostname) return sendError(reply, 400, "Не передан Host");
    const url = new URL(request.raw.url ?? "/", "http://site.local");
    const apiHost = hostingApiHost();
    const isApiHost = Boolean(apiHost && hostname === apiHost);
    if (isApiHost) await apiCors(reply, request, deps);
    // Preflight обслуживаем до поиска сайта: браузер не присылает с ним полезное тело.
    if (isApiHost && request.method === "OPTIONS") return reply.code(204).send();

    // Первый барьер — память процесса: он не ходит в базу и отсекает всплеск до любых запросов.
    const globalBudget = localBudget.take(localBudgetKey("global"), budgetOptions.globalRps, budgetOptions.globalBurst);
    if (!globalBudget.allowed) return sendRateLimited(reply, globalBudget.retryAfter);
    const ipBudget = localBudget.take(localBudgetKey("ip", request.ip), budgetOptions.ipRps, budgetOptions.ipBurst);
    if (!ipBudget.allowed) return sendRateLimited(reply, ipBudget.retryAfter);

    const target = isApiHost ? apiTarget(hostname, url.pathname) : null;
    if (isApiHost && !target) return sendError(reply, 404, "Сайт не найден");
    const site = target
      ? await deps.getSiteBySlug(target.slug).catch(() => null)
      : await resolveSite(hostname, deps).catch(() => null);
    if (!site || site.status !== "live" || !site.activeReleaseId) return sendError(reply, 404, "Сайт не найден");
    const siteBudget = localBudget.take(localBudgetKey("site", site.id), budgetOptions.siteRps, budgetOptions.siteBurst);
    if (!siteBudget.allowed) return sendRateLimited(reply, siteBudget.retryAfter);
    // API-хост идёт напрямую в NLB, мимо CDN. Считаем частоту до чтения манифеста и запуска
    // контейнера, чтобы поток с одного IP не занимал слоты функций.
    if (isApiHost) {
      const verdict = await (deps.apiRateLimit ?? ((siteId, ip) => checkFunctionsApiRateLimit(siteId, ip)))(site.id, request.ip);
      if (!verdict.allowed) return sendRateLimited(reply, verdict.retryAfter, "Слишком много запросов к API сайта");
    }
    // Общие окна в PostgreSQL: один сайт или аккаунт не должен выесть обе ноды с разных IP.
    if (deps.sharedBudget) {
      const shared = await deps.sharedBudget({ siteId: site.id, userId: site.userId });
      if (!shared.allowed) return sendRateLimited(reply, shared.retryAfter, "Слишком много запросов к функциям сайта");
    }
    // Фиксируем релиз в локальной переменной: замыкание execute теряет narrowing поля.
    const activeReleaseId = site.activeReleaseId;

    const manifest = await deps.readManifest(
      path.join(hostingFunctionsDir(site.slug, activeReleaseId), "manifest.json"),
    ).catch(() => null);
    if (!manifest?.functions.length) return sendError(reply, 404, "У сайта нет функций");

    if (target) url.pathname = target.pathname;
    const fn = manifest.functions.find(entry => entry.path === url.pathname);
    if (!fn) return sendError(reply, 404, "Функция не найдена", { path: url.pathname });
    if (!fn.methods.includes(request.method as never)) {
      reply.header("allow", fn.methods.join(", "));
      return sendError(reply, 405, "Метод не разрешён");
    }

    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.headers)) {
      if (Array.isArray(value)) headers[key] = value.join(", ");
      else if (typeof value === "string") headers[key] = value;
    }
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const input: FunctionRequest = {
      method: request.method,
      path: url.pathname,
      query: queryParams(url),
      search: url.search,
      headers,
      bodyBase64: body.toString("base64"),
    };

    // Кеш — публичные GET/HEAD без cookie, Authorization, токенов и Range: явный
    // `cache.ttlSeconds` из манифеста или TTL платформы для read-only функций.
    // POST/PUT/PATCH/DELETE не кешируются независимо от манифеста.
    const cachePolicy = functionResponseCache.enabled
      ? functionCachePolicyForRequest({
        cache: fn.cache,
        methods: fn.methods,
        requestMethod: request.method,
        headers: request.headers,
        defaultTtlSeconds: functionResponseCache.defaultTtlSeconds,
      })
      : null;
    const cacheKey = cachePolicy
      ? functionCacheKey({
        siteId: site.id,
        releaseId: activeReleaseId,
        functionName: fn.name,
        method: request.method,
        path: url.pathname,
        search: url.search,
        accept: request.headers.accept,
        acceptLanguage: request.headers["accept-language"],
      })
      : "";
    const cached = cacheKey ? functionResponseCache.lookup(cacheKey) : null;

    let release: (() => void) | undefined;
    let metricStatus = 502;
    let metricBytes = 0;
    const finishMetric = functionMetrics.begin();
    try {
      if (cached) {
        functionMetrics.recordCacheHit();
        metricStatus = cached.status;
        metricBytes = cached.body.byteLength;
        reply.header("x-function-cache", "HIT");
        return reply.code(cached.status).headers(publicHeaders(cached.headers)).send(cached.body);
      }
      if (cacheKey) functionMetrics.recordCacheMiss();

      const execute = async () => {
        // Облачная функция не занимает локальный слот Docker: лимиты Yandex считает сам,
        // а лимиты двери (частота, бюджет, очередь ноды) проверены выше.
        const mode = await (deps.resolveExecutor ?? (async target => (await resolveFunctionExecutor(target)).mode))({
          siteId: site.id,
          slug: site.slug,
          releaseId: activeReleaseId,
        });
        if (mode === "local") {
          release = await (deps.acquireSlot ?? (siteId => functionLimiter.acquire(siteId)))(site.projectId);
        }
        const env = await deps.secrets(site.projectId);
        const result = await deps.invoke({
          artifactDir: hostingFunctionDir(site.slug, activeReleaseId, fn.name),
          fn,
          request: input,
          env,
          projectId: site.projectId,
          siteId: site.id,
          slug: site.slug,
          releaseId: activeReleaseId,
        });
        if (result.jobs?.length) {
          // Постановка до ответа: если очередь недоступна, клиент не должен получить 202
          // и решить, что задача принята.
          await deps.enqueueJobs?.({ site, requests: result.jobs });
        }
        if (MUTATING_METHODS.has(request.method) && result.status >= 200 && result.status < 400) {
          // Успешная запись через API сайта (админка, заказ) меняет данные: сбрасываем кеш
          // публичных GET этого сайта на всех нодах, чтобы правка была видна сразу.
          await (deps.invalidateCache ?? invalidateFunctionCache)(site.id).catch(error => {
            logFunctionEvent("warn", "function cache invalidation failed", {
              site: site.slug,
              error: clip(error instanceof Error ? error.message : String(error)),
            });
          });
        }
        return result;
      };

      const result = cacheKey ? await functionResponseCache.load(cacheKey, execute) : await execute();
      if (cachePolicy) {
        functionResponseCache.store(cacheKey, result, cachePolicy.ttlSeconds, undefined, {
          allowNoStore: cachePolicy.allowNoStore === true,
        });
      }
      metricStatus = result.status;
      metricBytes = result.body.byteLength;
      return reply.code(result.status).headers(publicHeaders(result.headers)).send(result.body);
    } catch (error) {
      if (error instanceof FunctionCapacityError) {
        functionMetrics.recordCapacityRejection();
        metricStatus = error.statusCode;
        reply.header("retry-after", "1");
        return sendError(reply, error.statusCode, error.message, { code: error.code });
      }
      if (error instanceof FunctionInvokeError) {
        functionMetrics.recordInvokeFailure();
        metricStatus = error.statusCode;
        logFunctionEvent("warn", "function failed", {
          site: site.slug,
          function: fn.name,
          status: error.statusCode,
          error: clip(error.message),
        });
        return sendError(reply, error.statusCode, error.message, { function: fn.name });
      }
      if (error instanceof HostingError) {
        functionMetrics.recordJobEnqueueFailure();
        metricStatus = error.statusCode;
        logFunctionEvent("warn", "function job enqueue failed", {
          site: site.slug,
          function: fn.name,
          status: error.statusCode,
          error: clip(error.message),
        });
        return sendError(reply, error.statusCode, error.message, { code: error.code, function: fn.name });
      }
      functionMetrics.recordCrash();
      logFunctionEvent("error", "function crashed", { site: site.slug, function: fn.name }, error);
      return sendError(reply, 502, "Функция завершилась с ошибкой", { function: fn.name });
    } finally {
      finishMetric(metricStatus, metricBytes);
      release?.();
    }
  });

  return app;
}

let running: FastifyInstance | null = null;

export function functionsHostPort() {
  const value = Number(process.env.HOSTING_FUNCTIONS_PORT ?? 8792);
  return Number.isInteger(value) && value > 0 && value < 65_536 ? value : 8792;
}

export function functionsHostEnabled() {
  return (process.env.HOSTING_FUNCTIONS_ENABLED ?? "1").trim() !== "0";
}

export async function startFunctionsHostServer(): Promise<{ started: boolean; port?: number; reason?: string }> {
  if (!functionsHostEnabled()) return { started: false, reason: "HOSTING_FUNCTIONS_ENABLED=0" };
  if (running) return { started: true, port: functionsHostPort() };
  const app = createFunctionsHostServer();
  await app.listen({ host: "0.0.0.0", port: functionsHostPort() });
  running = app;
  return { started: true, port: functionsHostPort() };
}

export async function stopFunctionsHostServer() {
  const current = running;
  running = null;
  if (current) await current.close();
}

export function describeFunctionsHostServer() {
  if (!functionsHostEnabled()) return "serverless-функции: дверь выключена (HOSTING_FUNCTIONS_ENABLED=0)";
  return "serverless-функции: дверь 0.0.0.0:" + functionsHostPort() + ", маршрут /api/*, одноразовый контейнер на запрос, " +
    functionLimiter.describe() + ", " + requestGate.describe() + ", " +
    describeFunctionsApiRateLimit() + ", " + describeFunctionsSharedBudget();
}
