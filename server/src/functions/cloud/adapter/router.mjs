/**
 * Точка входа облачной функции сайта (Yandex Cloud Functions, runtime nodejs22).
 *
 * Один пакет на сайт: этот router, `package.json`, `manifest.json` релиза и бандлы
 * `functions/<name>/index.mjs`, `jobs/<name>/index.mjs`. Дверь на ВМ вызывает функцию
 * по HTTPS с конвертом:
 *
 *   { v: 1, kind: "http" | "job", functionName, request: FunctionRequest, env: {...} }
 *
 * Обработчик получает тот же `{ method, path, query, search, headers, body }`, что и в
 * локальном контейнере (`worker.mjs`), и возвращает строку, Buffer, `{status,headers,body}`
 * или `Response`. Наружу отдаётся внешний HTTP 200 Yandex с телом-конвертом:
 *
 *   { ok: true, status, headers, bodyBase64, jobs? } | { ok: false, error }
 *
 * Модуль функции импортируется только по требованию: холодный старт не выполняет
 * top-level код остальных функций сайта. При смене env между вызовами на тёплом
 * экземпляре кэш модулей сбрасывается: секреты проекта не переходят из одного
 * вызова в другой. Значения env из текста ошибок вычищаются.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_ENVELOPE_BYTES = 3 * 1024 * 1024;
const DB_CA_FILE = "/tmp/webnestdev-db-ca.crt";
const RESERVED_ENV = /^(PATH|HOME|NODE_OPTIONS|PORT|WEBNESTDEV_)/i;
const SECRET_ENV_KEY = /(?:PASS|SECRET|TOKEN|KEY|AUTH|COOKIE|SESSION|CREDENTIAL|PRIVATE|DATABASE_URL|DSN|CONNECTION_STRING)/i;
const SAFE_HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

let manifestPromise = null;
let modules = new Map();
let envHash = "";
let appliedEnvKeys = new Set();
let caHash = "";

function loadManifest() {
  manifestPromise ??= readFile(path.join(ROOT, "manifest.json"), "utf8").then(text => JSON.parse(text));
  return manifestPromise;
}

function fail(message) {
  return {
    statusCode: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ ok: false, error: String(message).slice(0, 2000) }),
  };
}

function redact(text, env) {
  let output = String(text);
  const values = Object.entries(env)
    .filter(([key, value]) => typeof value === "string" && ((value.length >= 4 && SECRET_ENV_KEY.test(key)) || value.length >= 8))
    .map(([, value]) => value)
    .sort((left, right) => right.length - left.length);
  for (const value of values) output = output.split(value).join("***");
  return output;
}

function normalizeBody(value) {
  if (value === undefined || value === null) return Buffer.alloc(0);
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  return Buffer.from(String(value), "utf8");
}

function normalizeHeaders(input) {
  const output = {};
  if (!input || typeof input !== "object") return output;
  for (const [name, value] of Object.entries(input)) {
    if (!SAFE_HEADER_NAME.test(name)) continue;
    if (/^(connection|transfer-encoding|content-length|keep-alive)$/i.test(name)) continue;
    if (Array.isArray(value)) {
      output[name] = value.map(String).join(", ");
    } else {
      const text = String(value ?? "");
      if (/[\r\n]/.test(text)) continue;
      output[name] = text;
    }
  }
  return output;
}

async function normalizeResponse(result) {
  if (result instanceof Response) {
    const body = Buffer.from(await result.arrayBuffer());
    return { status: result.status, headers: normalizeHeaders(Object.fromEntries(result.headers.entries())), body };
  }
  if (typeof result === "string" || Buffer.isBuffer(result) || result instanceof Uint8Array) {
    return { status: 200, headers: {}, body: normalizeBody(result) };
  }
  if (!result || typeof result !== "object") {
    return { status: 204, headers: {}, body: Buffer.alloc(0) };
  }
  const status = Number.isInteger(result.status) && result.status >= 100 && result.status <= 599 ? result.status : 200;
  return { status, headers: normalizeHeaders(result.headers), body: normalizeBody(result.body) };
}

function normalizeJobs(result) {
  if (!result || typeof result !== "object" || Array.isArray(result) || !Array.isArray(result.jobs)) return undefined;
  return result.jobs;
}

function isPrivateHost(hostname) {
  return /^10\./.test(hostname) || /^192\.168\./.test(hostname) || /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) || /\.internal$/i.test(hostname) || hostname === "localhost";
}

/**
 * Путь к файлу CA в секретах проекта (`/workspace/.webnestdev-db-ca.crt` у контейнера)
 * в облаке недоступен: адаптер пишет тот же PEM в `/tmp` и переводит `sslrootcert` на
 * него. Приватный адрес PgBouncer из облака недоступен тоже — если задан публичный хост
 * (`CLIENT_DB_PUBLIC_HOST`), он подставляется в `DATABASE_URL`. Строка подключения не
 * логируется.
 */
async function prepareDatabaseEnv(env) {
  if (env.DATABASE_URL && env.CLIENT_DB_PUBLIC_HOST) {
    try {
      const url = new URL(env.DATABASE_URL);
      if (isPrivateHost(url.hostname)) {
        url.hostname = env.CLIENT_DB_PUBLIC_HOST;
        env.DATABASE_URL = url.toString();
      }
    } catch {
      // не-URL строка (параметры libpq) остаётся как есть
    }
  }
  const caBase64 = env.CLIENT_DB_CA_PEM_B64;
  const caPlain = env.CLIENT_DB_CA_PEM;
  const ca = caBase64 ? Buffer.from(caBase64, "base64").toString("utf8") : caPlain;
  if (typeof ca === "string" && ca.includes("BEGIN CERTIFICATE")) {
    const hash = createHash("sha256").update(ca).digest("hex");
    if (hash !== caHash) {
      await writeFile(DB_CA_FILE, ca, { encoding: "utf8", mode: 0o600 });
      caHash = hash;
    }
    if (env.DATABASE_URL) {
      env.DATABASE_URL = env.DATABASE_URL.replace(/([?&]sslrootcert=)[^&]*/, "$1" + DB_CA_FILE);
      process.env.DATABASE_URL = env.DATABASE_URL;
    }
  }
}

async function prepareEnv(source) {
  const next = {};
  for (const [key, value] of Object.entries(source && typeof source === "object" ? source : {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)) continue;
    if (RESERVED_ENV.test(key)) continue;
    if (typeof value !== "string") continue;
    next[key] = value;
  }
  await prepareDatabaseEnv(next);
  const hash = createHash("sha256").update(JSON.stringify(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)))).digest("hex").slice(0, 16);
  if (hash !== envHash) {
    for (const key of appliedEnvKeys) {
      if (!(key in next)) delete process.env[key];
    }
    for (const [key, value] of Object.entries(next)) process.env[key] = value;
    appliedEnvKeys = new Set(Object.keys(next));
    envHash = hash;
    modules = new Map();
  }
  return next;
}

async function loadHandler(kind, entry) {
  const key = kind + ":" + entry.name;
  const cached = modules.get(key);
  if (cached) return cached;
  const moduleUrl = pathToFileURL(path.join(ROOT, kind, entry.name, "index.mjs")).href + "?e=" + envHash;
  const loaded = await import(moduleUrl);
  const exportName = String(entry.handler || "").split("#")[1] || "handler";
  const handler = loaded[exportName] ?? loaded.default;
  if (typeof handler !== "function") throw new Error("Функция «" + entry.name + "» не экспортирует " + exportName);
  modules.set(key, handler);
  return handler;
}

export async function handler(event) {
  let env = {};
  try {
    const raw = typeof event?.body === "string" ? event.body : "";
    const text = event?.isBase64Encoded ? Buffer.from(raw, "base64").toString("utf8") : raw;
    let envelope;
    try {
      envelope = JSON.parse(text);
    } catch {
      return fail("Тело вызова — не JSON");
    }
    if (!envelope || envelope.v !== 1) return fail("Неизвестная версия конверта вызова");
    env = await prepareEnv(envelope.env);

    const manifest = await loadManifest();
    const kind = envelope.kind === "job" ? "jobs" : "functions";
    const entries = kind === "jobs" ? manifest.jobs || [] : manifest.functions || [];
    const entry = entries.find(item => item && item.name === envelope.functionName);
    if (!entry) return fail("Функция не найдена в релизе: " + String(envelope.functionName).slice(0, 80));

    const source = envelope.request && typeof envelope.request === "object" ? envelope.request : {};
    const bodyBase64 = typeof source.bodyBase64 === "string" ? source.bodyBase64 : "";
    if (Buffer.byteLength(bodyBase64, "base64") > MAX_REQUEST_BYTES) {
      return fail("Тело запроса больше 1 МиБ");
    }
    const request = {
      method: typeof source.method === "string" ? source.method : kind === "jobs" ? "JOB" : "GET",
      path: typeof source.path === "string" ? source.path : "/",
      query: source.query && typeof source.query === "object" ? source.query : {},
      search: typeof source.search === "string" ? source.search : "",
      headers: source.headers && typeof source.headers === "object" ? source.headers : {},
      body: Buffer.from(bodyBase64, "base64"),
    };

    const run = await loadHandler(kind, entry);
    const result = await run(request);
    const normalized = await normalizeResponse(result);
    if (normalized.body.byteLength > MAX_RESPONSE_BYTES) return fail("Ответ функции больше 2 МиБ");
    const jobs = normalizeJobs(result);
    const response = {
      ok: true,
      status: normalized.status,
      headers: normalized.headers,
      bodyBase64: normalized.body.toString("base64"),
      ...(jobs ? { jobs } : {}),
    };
    const serialized = JSON.stringify(response);
    if (Buffer.byteLength(serialized, "utf8") > MAX_ENVELOPE_BYTES) {
      return fail("Ответ функции вместе с заданиями больше 3 МиБ");
    }
    return {
      statusCode: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
      body: serialized,
    };
  } catch (error) {
    return fail(redact(error instanceof Error ? error.message : String(error), env));
  }
}

export default { handler };
