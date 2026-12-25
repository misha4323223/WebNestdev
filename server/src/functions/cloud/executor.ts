import { getReleaseCloudDeployment, type ReleaseCloudDeployment } from "../../hosting/cloud-deployments.js";
import { FunctionCapacityError } from "../function-limiter.js";
import {
  FunctionInvokeError,
  invokeFunction,
  normalizeBackgroundJobRequests,
  normalizeHeaders,
  redactEnvSecrets,
  safeEnv,
  type FunctionRequest,
  type FunctionResponse,
  type InvokableFunction,
} from "../invoke.js";
import { createCloudFunctionsClient, type CloudFunctionsClient } from "./api.js";
import { cloudFunctionsConfig, cloudFunctionsSiteEnabled, type CloudFunctionsConfig } from "./config.js";
import { cloudDatabaseEnv } from "./db-env.js";
import { getCloudFunctionsIamToken, resetCloudIamTokenCache } from "./iam.js";

/**
 * Выбор исполнителя функции сайта: локальный Docker-контейнер или Yandex Cloud Functions.
 *
 * Облако выбирается только если флаг включён, сайт в allowlist (или список пуст) и у
 * релиза есть готовая привязка `ready` с functionId/versionId/тегом. Во всех остальных
 * случаях (предпросмотр, старые релизы, выключенный флаг, сайт вне пилота) — локальный
 * контейнер, как раньше. При сбое облака (сеть, таймаут, 429/5xx Yandex) и включённом
 * `YANDEX_FUNCTIONS_FALLBACK_LOCAL` вызов повторяется локально, пока бандл лежит в релизе.
 */

export type FunctionExecutorMode = "local" | "cloud";

export type SiteFunctionInvocation = {
  artifactDir: string;
  fn: InvokableFunction;
  request: FunctionRequest;
  env?: Record<string, string>;
  projectId: string;
  maxTimeoutMs?: number;
  /** Сайт и релиз нужны для выбора облачного исполнителя; без них — всегда локально. */
  siteId?: string;
  slug?: string;
  releaseId?: string;
  /** Точка подмены Docker CLI для тестов (как у invokeFunction). */
  run?: Parameters<typeof invokeFunction>[0]["run"];
};

/** Ошибка облачного вызова; `retryable` — можно ли повторить локально (сеть/5xx Yandex). */
export class CloudInvokeError extends FunctionInvokeError {
  constructor(message: string, statusCode: number, readonly retryable: boolean) {
    super(message, statusCode);
    this.name = "CloudInvokeError";
  }
}

export type CloudInvokeInput = {
  fn: InvokableFunction;
  request: FunctionRequest;
  env?: Record<string, string>;
  deployment: ReleaseCloudDeployment;
  maxTimeoutMs?: number;
  config: CloudFunctionsConfig;
};

export type CloudExecutorDeps = {
  config?: CloudFunctionsConfig;
  deployment?: (releaseId: string) => Promise<ReleaseCloudDeployment | null>;
  local?: (input: SiteFunctionInvocation) => Promise<FunctionResponse>;
  invokeCloud?: (input: CloudInvokeInput) => Promise<FunctionResponse>;
};

const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;

let cachedClient: { key: string; client: CloudFunctionsClient } | null = null;

function clientFor(config: CloudFunctionsConfig): CloudFunctionsClient {
  const key = [config.folderId, config.saKeyFile ?? "", config.saKey ? "inline:" + config.saKey.length : ""].join("|");
  if (cachedClient?.key === key) return cachedClient.client;
  const client = createCloudFunctionsClient({
    token: () => getCloudFunctionsIamToken(config),
    refreshToken: () => {
      resetCloudIamTokenCache();
      return getCloudFunctionsIamToken(config, { force: true });
    },
  });
  cachedClient = { key, client };
  return client;
}

export async function resolveFunctionExecutor(
  input: { siteId?: string; slug?: string; releaseId?: string },
  options: { config?: CloudFunctionsConfig; deployment?: (releaseId: string) => Promise<ReleaseCloudDeployment | null> } = {},
): Promise<{ mode: FunctionExecutorMode; deployment?: ReleaseCloudDeployment }> {
  const config = options.config ?? cloudFunctionsConfig();
  if (!config.enabled || !input.siteId || !input.slug || !input.releaseId) return { mode: "local" };
  if (!cloudFunctionsSiteEnabled(input.slug, config)) return { mode: "local" };
  const lookup = options.deployment ?? getReleaseCloudDeployment;
  const deployment = await lookup(input.releaseId).catch(() => null);
  if (
    deployment &&
    deployment.status === "ready" &&
    deployment.siteId === input.siteId &&
    deployment.functionId &&
    deployment.versionId &&
    deployment.versionTag
  ) {
    return { mode: "cloud", deployment };
  }
  return { mode: "local" };
}

function yandexRequestId(response: { requestId?: string }) {
  return response.requestId ? " (requestId " + response.requestId + ")" : "";
}

export async function invokeCloudFunction(input: CloudInvokeInput, clientOverride?: CloudFunctionsClient): Promise<FunctionResponse> {
  const { fn, request, deployment, config } = input;
  if (Buffer.byteLength(request.bodyBase64, "base64") > MAX_REQUEST_BYTES) {
    throw new FunctionInvokeError("Тело запроса больше 1 МиБ", 413);
  }
  const env = safeEnv(cloudDatabaseEnv(input.env, { host: config.dbPublicHost, caFile: config.dbCaFile }));
  const timeoutLimit = Math.min(60_000, Math.max(100, input.maxTimeoutMs ?? 30_000));
  const timeoutMs = Math.min(timeoutLimit, Math.max(100, fn.timeoutMs || DEFAULT_TIMEOUT_MS));
  const envelope = {
    v: 1,
    kind: request.method === "JOB" ? "job" : "http",
    functionName: fn.name,
    request,
    env,
  };
  let body: string;
  try {
    body = JSON.stringify(envelope);
  } catch {
    throw new CloudInvokeError("Не удалось сериализовать вызов функции", 500, false);
  }

  let response: { status: number; text: string; requestId: string };
  try {
    response = await (clientOverride ?? clientFor(config)).invoke({
      functionId: deployment.functionId,
      tag: deployment.versionTag,
      body,
      timeoutMs: timeoutMs + 5_000,
    });
  } catch (error) {
    const message = redactEnvSecrets(error instanceof Error ? error.message : String(error), env);
    throw new CloudInvokeError(message.slice(0, 500) || "Облачная функция недоступна", 504, true);
  }

  if (response.status === 429 || response.status === 503) {
    throw new FunctionCapacityError("Облачная функция сейчас перегружена. Повторите запрос через секунду.");
  }
  if (response.status === 403 || response.status === 401) {
    throw new CloudInvokeError(
      "Облачная функция отклонила вызов (" + response.status + ")" + yandexRequestId(response),
      502,
      false,
    );
  }
  if (response.status === 404) {
    throw new CloudInvokeError("Облачная функция или версия не найдена (404)" + yandexRequestId(response), 502, false);
  }
  if (response.status !== 200) {
    throw new CloudInvokeError(
      "Облачная функция завершилась с ошибкой (" + response.status + ")" + yandexRequestId(response),
      response.status === 504 ? 504 : 502,
      response.status >= 500,
    );
  }

  type Envelope = {
    ok?: boolean;
    status?: number;
    headers?: Record<string, string>;
    bodyBase64?: string;
    error?: string;
    jobs?: unknown;
  };
  let payload: unknown;
  try {
    payload = JSON.parse(response.text);
  } catch {
    throw new CloudInvokeError("Облачная функция вернула не JSON", 502, false);
  }
  // HTTPS-вызов Yandex отдаёт телом ответа `body` обработчика, то есть готовый конверт.
  // Старый формат с обёрткой `{ statusCode, body, isBase64Encoded }` тоже принимаем.
  let parsed: Envelope;
  if (payload && typeof payload === "object" && typeof (payload as Envelope).ok === "boolean") {
    parsed = payload as Envelope;
  } else {
    const outer = payload as { body?: string; isBase64Encoded?: boolean } | null;
    if (typeof outer?.body !== "string") {
      throw new CloudInvokeError("Облачная функция вернула не JSON-конверт", 502, false);
    }
    const innerText = outer.isBase64Encoded ? Buffer.from(outer.body, "base64").toString("utf8") : outer.body;
    try {
      parsed = JSON.parse(innerText) as Envelope;
    } catch {
      throw new CloudInvokeError("Облачная функция вернула не JSON-конверт", 502, false);
    }
  }
  if (!parsed?.ok) {
    const message = redactEnvSecrets(String(parsed?.error || "Функция завершилась с ошибкой"), env);
    throw new CloudInvokeError(message.slice(0, 2_000), 502, false);
  }
  const status = Number.isInteger(parsed.status) && parsed.status! >= 100 && parsed.status! <= 599 ? parsed.status! : 200;
  const resultBody = Buffer.from(typeof parsed.bodyBase64 === "string" ? parsed.bodyBase64 : "", "base64");
  if (resultBody.byteLength > MAX_RESPONSE_BYTES) throw new CloudInvokeError("Ответ функции больше 2 МиБ", 502, false);
  const jobs = parsed.jobs === undefined ? undefined : normalizeBackgroundJobRequests(parsed.jobs);
  return {
    status,
    headers: normalizeHeaders(parsed.headers ?? {}),
    body: resultBody,
    ...(jobs?.length ? { jobs } : {}),
  };
}

export async function invokeSiteFunction(
  input: SiteFunctionInvocation,
  overrides: CloudExecutorDeps = {},
): Promise<FunctionResponse> {
  const local = overrides.local ?? invokeFunction;
  const config = overrides.config ?? cloudFunctionsConfig();
  let deployment: ReleaseCloudDeployment | undefined;
  if (input.siteId && input.slug && input.releaseId) {
    const resolved = await resolveFunctionExecutor(
      { siteId: input.siteId, slug: input.slug, releaseId: input.releaseId },
      { config, deployment: overrides.deployment },
    );
    deployment = resolved.deployment;
  }
  if (!deployment) return local(input);

  const invokeCloud = overrides.invokeCloud ?? invokeCloudFunction;
  try {
    return await invokeCloud({
      fn: input.fn,
      request: input.request,
      env: input.env,
      deployment,
      maxTimeoutMs: input.maxTimeoutMs,
      config,
    });
  } catch (error) {
    const retryable = error instanceof FunctionCapacityError || (error instanceof CloudInvokeError && error.retryable);
    if (retryable && config.fallbackLocal) {
      console.warn(
        "[functions] облако недоступно, локальный fallback: site=" + JSON.stringify(input.slug ?? "") +
          " error=" + JSON.stringify((error instanceof Error ? error.message : String(error)).slice(0, 200)),
      );
      return local(input);
    }
    if (error instanceof FunctionInvokeError || error instanceof FunctionCapacityError) throw error;
    throw new CloudInvokeError("Облачная функция завершилась с ошибкой", 502, false);
  }
}
