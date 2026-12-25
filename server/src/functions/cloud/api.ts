/**
 * REST-клиент Yandex Cloud Functions.
 *
 * Только управление функциями/версиями/тегами и HTTPS-вызов приватной функции. Секреты
 * (IAM-токен, тело конверта с env) в тексты ошибок не попадают: наружу отдаются статус,
 * сообщение Yandex и `requestId`. Создание/удаление возвращают Operation — клиент ждёт
 * `done: true` опросом operation API и проверяет `error`.
 */

const FUNCTIONS_HOST = "https://serverless-functions.api.cloud.yandex.net";
const OPERATION_HOST = "https://operation.api.cloud.yandex.net";
const INVOKE_HOST = "https://functions.yandexcloud.net";
const API_TIMEOUT_MS = 20_000;
const DEFAULT_OPERATION_TIMEOUT_MS = 120_000;
const DEFAULT_POLL_MS = 1_000;
const MAX_ERROR_TEXT = 400;

export class CloudApiError extends Error {
  readonly provider = "yandex";

  constructor(
    message: string,
    readonly status: number,
    readonly requestId = "",
  ) {
    super(message);
    this.name = "CloudApiError";
  }
}

export type CloudFunctionResource = {
  id: string;
  name?: string;
  folderId?: string;
  labels?: Record<string, string>;
};

export type CloudVersionResource = {
  id: string;
  functionId?: string;
  tags?: string[];
};

export type CloudOperation = {
  id: string;
  done?: boolean;
  error?: { code?: number; message?: string };
  response?: unknown;
};

export type CloudVersionInput = {
  functionId: string;
  runtime: string;
  entrypoint: string;
  memoryBytes: number;
  executionTimeout: string;
  /** Пакет из бакета Yandex Object Storage (большие ZIP). */
  package?: { bucketName: string; objectName: string; sha256: string };
  /** ZIP целиком в base64 (до 50 МБ строки) — без бакета. */
  content?: string;
  description?: string;
};

export type CloudInvokeHttpResponse = {
  status: number;
  text: string;
  requestId: string;
};

export type CloudFunctionsClient = {
  listFunctions(folderId: string): Promise<CloudFunctionResource[]>;
  createFunction(input: { folderId: string; name: string; labels?: Record<string, string> }): Promise<CloudFunctionResource>;
  createVersion(input: CloudVersionInput): Promise<CloudVersionResource>;
  setTag(versionId: string, tag: string): Promise<void>;
  removeTag(versionId: string, tag: string): Promise<void>;
  deleteVersion(versionId: string): Promise<void>;
  deleteFunction(functionId: string): Promise<void>;
  invoke(input: { functionId: string; tag: string; body: string; timeoutMs: number }): Promise<CloudInvokeHttpResponse>;
};

export type CloudFunctionsClientOptions = {
  token: () => Promise<string>;
  refreshToken?: () => Promise<string>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  pollIntervalMs?: number;
  operationTimeoutMs?: number;
};

type RequestOptions = {
  method?: string;
  body?: unknown;
  timeoutMs?: number;
  allowNotFound?: boolean;
};

function clip(value: string) {
  return value.length > MAX_ERROR_TEXT ? value.slice(0, MAX_ERROR_TEXT) + "…" : value;
}

function errorFromBody(status: number, text: string, headerRequestId: string | null) {
  let message = clip(text.trim());
  let requestId = headerRequestId ?? "";
  try {
    const parsed = JSON.parse(text) as {
      message?: string;
      errorCode?: string;
      errorMessage?: string;
      requestId?: string;
      details?: Array<{ message?: string }>;
    };
    message = clip(parsed.message ?? parsed.errorMessage ?? parsed.errorCode ?? message);
    if (parsed.requestId) requestId = parsed.requestId;
    else if (!requestId && parsed.details?.length) {
      const detailMessage = parsed.details.find(item => item?.message)?.message;
      if (detailMessage) message = clip(detailMessage);
    }
  } catch {
    // не-JSON ответ остаётся текстом
  }
  return new CloudApiError(
    "Yandex Cloud Functions вернул " + status + (message ? ": " + message : "") + (requestId ? " (requestId " + requestId + ")" : ""),
    status,
    requestId,
  );
}

export function createCloudFunctionsClient(options: CloudFunctionsClientOptions): CloudFunctionsClient {
  const fetchImpl = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const pollMs = options.pollIntervalMs ?? DEFAULT_POLL_MS;
  const operationTimeoutMs = options.operationTimeoutMs ?? DEFAULT_OPERATION_TIMEOUT_MS;
  let currentToken: string | null = null;

  async function token(refresh = false) {
    if (refresh && options.refreshToken) {
      currentToken = await options.refreshToken();
      return currentToken;
    }
    if (!currentToken) currentToken = await options.token();
    return currentToken;
  }

  async function send(url: string, init: { method: string; body?: string; headers?: Record<string, string> }, timeoutMs: number) {
    let value = await token();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: init.method,
          headers: {
            ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
            ...init.headers,
            Authorization: "Bearer " + value,
          },
          ...(init.body === undefined ? {} : { body: init.body }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
        throw new CloudApiError(
          timeout ? "Yandex Cloud Functions не ответил за " + Math.round(timeoutMs / 1000) + " с" : "Yandex Cloud Functions недоступен: " + (error instanceof Error ? error.message : String(error)),
          0,
        );
      }
      if (response.status === 401 && attempt === 0 && options.refreshToken) {
        value = await token(true);
        continue;
      }
      return response;
    }
    throw new CloudApiError("Yandex Cloud Functions отклонил IAM-токен (401)", 401);
  }

  async function request<T>(url: string, requestOptions: RequestOptions = {}): Promise<T | null> {
    const response = await send(
      url,
      {
        method: requestOptions.method ?? "GET",
        ...(requestOptions.body === undefined ? {} : { body: JSON.stringify(requestOptions.body) }),
      },
      requestOptions.timeoutMs ?? API_TIMEOUT_MS,
    );
    const text = await response.text().catch(() => "");
    if (requestOptions.allowNotFound && response.status === 404) return null;
    if (!response.ok) throw errorFromBody(response.status, text, response.headers.get("x-request-id"));
    if (!text.trim()) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new CloudApiError("Yandex Cloud Functions вернул не JSON (" + response.status + ")", response.status);
    }
  }

  async function waitOperation(operation: CloudOperation | null, action: string): Promise<unknown> {
    if (!operation?.id) throw new CloudApiError("Yandex Cloud Functions не вернул операцию: " + action, 502);
    const deadline = Date.now() + operationTimeoutMs;
    let current = operation;
    for (;;) {
      if (current.done) {
        if (current.error) {
          throw new CloudApiError(
            "Операция Yandex «" + action + "» завершилась ошибкой: " + clip(current.error.message ?? "код " + current.error.code),
            502,
          );
        }
        return current.response;
      }
      if (Date.now() >= deadline) {
        throw new CloudApiError("Операция Yandex «" + action + "» не завершилась за " + Math.round(operationTimeoutMs / 1000) + " с", 504);
      }
      await sleep(pollMs);
      const next = await request<CloudOperation>(OPERATION_HOST + "/operations/" + encodeURIComponent(current.id));
      if (!next?.id) throw new CloudApiError("Операция Yandex «" + action + "» пропала", 502);
      current = next;
    }
  }

  return {
    async listFunctions(folderId) {
      const result = await request<{ functions?: CloudFunctionResource[] }>(
        FUNCTIONS_HOST + "/functions/v1/functions?folderId=" + encodeURIComponent(folderId),
      );
      return result?.functions ?? [];
    },

    async createFunction(input) {
      const operation = await request<CloudOperation>(FUNCTIONS_HOST + "/functions/v1/functions", {
        method: "POST",
        body: {
          folderId: input.folderId,
          name: input.name,
          ...(input.labels ? { labels: input.labels } : {}),
        },
      });
      const created = (await waitOperation(operation, "создание функции")) as CloudFunctionResource | null;
      if (!created?.id) throw new CloudApiError("Yandex не вернул созданную функцию", 502);
      return created;
    },

    async createVersion(input) {
      const operation = await request<CloudOperation>(FUNCTIONS_HOST + "/functions/v1/versions", {
        method: "POST",
        body: {
          functionId: input.functionId,
          runtime: input.runtime,
          entrypoint: input.entrypoint,
          resources: { memory: String(input.memoryBytes) },
          executionTimeout: input.executionTimeout,
          ...(input.content !== undefined
            ? { content: input.content }
            : input.package
              ? { package: {
                  bucketName: input.package.bucketName,
                  objectName: input.package.objectName,
                  sha256: input.package.sha256,
                } }
              : {}),
          ...(input.description ? { description: input.description } : {}),
        },
      });
      const created = (await waitOperation(operation, "создание версии")) as CloudVersionResource | null;
      if (!created?.id) throw new CloudApiError("Yandex не вернул созданную версию", 502);
      return created;
    },

    async setTag(versionId, tag) {
      const operation = await request<CloudOperation>(
        FUNCTIONS_HOST + "/functions/v1/versions/" + encodeURIComponent(versionId) + ":setTag",
        { method: "POST", body: { tag } },
      );
      await waitOperation(operation, "установка тега");
    },

    async removeTag(versionId, tag) {
      const operation = await request<CloudOperation>(
        FUNCTIONS_HOST + "/functions/v1/versions/" + encodeURIComponent(versionId) + ":removeTag",
        { method: "POST", body: { tag }, allowNotFound: true },
      );
      if (operation) await waitOperation(operation, "снятие тега");
    },

    async deleteVersion(versionId) {
      const operation = await request<CloudOperation>(
        FUNCTIONS_HOST + "/functions/v1/versions/" + encodeURIComponent(versionId) + "?force=true",
        { method: "DELETE", allowNotFound: true },
      );
      if (operation) await waitOperation(operation, "удаление версии");
    },

    async deleteFunction(functionId) {
      const operation = await request<CloudOperation>(
        FUNCTIONS_HOST + "/functions/v1/functions/" + encodeURIComponent(functionId),
        { method: "DELETE", allowNotFound: true },
      );
      if (operation) await waitOperation(operation, "удаление функции");
    },

    async invoke(input) {
      const url = INVOKE_HOST + "/" + encodeURIComponent(input.functionId) + "?tag=" + encodeURIComponent(input.tag);
      const response = await send(url, { method: "POST", body: input.body, headers: { "Content-Type": "application/json" } }, input.timeoutMs);
      const text = await response.text().catch(() => "");
      return { status: response.status, text, requestId: response.headers.get("x-request-id") ?? "" };
    },
  };
}
