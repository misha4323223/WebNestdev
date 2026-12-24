import { readFile } from "node:fs/promises";
import { parseServiceAccountKey, signServiceAccountJwt, type ServiceAccountKey } from "../../yandex/yandex-api.js";
import type { CloudFunctionsConfig } from "./config.js";

/**
 * IAM-токен для вызовов Yandex Cloud Functions.
 *
 * Авторизованный ключ сервисного аккаунта подписывает JWT (PS256), Yandex меняет его на
 * IAM-токен примерно на 12 часов. Токен кэшируется в памяти процесса до истечения (с
 * запасом 60 секунд) и переиспользуется всеми запросами; при 401 клиент API сбрасывает
 * кэш и берёт новый токен один раз.
 */

const IAM_TOKEN_URL = "https://iam.api.cloud.yandex.net/iam/v1/tokens";
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_TTL_MS = 30 * 60 * 1000;

type CachedToken = { identity: string; token: string; expiresAt: number };
let cachedKey: { source: string; key: ServiceAccountKey } | null = null;
let cachedToken: CachedToken | null = null;

export function resetCloudIamTokenCache() {
  cachedKey = null;
  cachedToken = null;
}

function keySource(config: CloudFunctionsConfig) {
  return (config.saKey ?? "") + "|" + (config.saKeyFile ?? "");
}

async function loadServiceAccountKey(config: CloudFunctionsConfig): Promise<ServiceAccountKey> {
  const source = keySource(config);
  if (cachedKey && cachedKey.source === source) return cachedKey.key;
  let text = "";
  if (config.saKey) {
    text = config.saKey;
  } else if (config.saKeyFile) {
    try {
      text = await readFile(config.saKeyFile, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "ошибка чтения";
      throw new Error("Не удалось прочитать ключ сервисного аккаунта функций (" + config.saKeyFile + "): " + code);
    }
  } else {
    throw new Error("Не задан ключ сервисного аккаунта для функций: YANDEX_FUNCTIONS_SA_KEY_FILE или YANDEX_FUNCTIONS_SA_KEY");
  }
  const key = parseServiceAccountKey(text);
  cachedKey = { source, key };
  return key;
}

export async function getCloudFunctionsIamToken(
  config: CloudFunctionsConfig,
  options: { fetch?: typeof fetch; now?: () => number; force?: boolean } = {},
): Promise<string> {
  const key = await loadServiceAccountKey(config);
  const identity = key.service_account_id + ":" + key.id;
  const now = (options.now ?? Date.now)();
  if (!options.force && cachedToken && cachedToken.identity === identity && cachedToken.expiresAt - 60_000 > now) {
    return cachedToken.token;
  }
  const fetchImpl = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(IAM_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jwt: signServiceAccountJwt(key, Math.floor(now / 1000)) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new Error(
      timeout
        ? "Yandex IAM не ответил за " + REQUEST_TIMEOUT_MS / 1000 + " с"
        : "Yandex IAM недоступен: " + (error instanceof Error ? error.message : String(error)),
    );
  }
  const text = await response.text().catch(() => "");
  if (!response.ok) {
    let detail = text.slice(0, 300);
    try {
      const parsed = JSON.parse(text) as { message?: string; error_description?: string };
      detail = parsed.message ?? parsed.error_description ?? detail;
    } catch {
      // не-JSON ответ остаётся текстом
    }
    throw new Error("Yandex IAM вернул " + response.status + (detail ? ": " + detail : ""));
  }
  let parsed: { iamToken?: string; expiresAt?: string };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    throw new Error("Yandex IAM вернул не JSON");
  }
  if (!parsed.iamToken) throw new Error("Yandex IAM не выдал токен");
  const expiresAt = parsed.expiresAt ? Date.parse(parsed.expiresAt) : now + DEFAULT_TTL_MS;
  cachedToken = { identity, token: parsed.iamToken, expiresAt: Number.isFinite(expiresAt) ? expiresAt : now + DEFAULT_TTL_MS };
  return cachedToken.token;
}
