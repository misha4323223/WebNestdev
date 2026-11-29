import { assertPublicUrl, requestPage, type ResolveName } from "../web/read-url.js";

/**
 * Polza Media API — универсальный асинхронный путь генерации медиа (`POST /api/v1/media`,
 * `GET /api/v1/media/{id}`).
 *
 * Зачем отдельный модуль: OpenAI-совместимые сервисы отдают готовый файл в ответе на один POST,
 * а Polza ставит задачу в очередь и возвращает `id`; результат появляется только после опроса
 * статуса. Видео почти всегда идёт этим путём — ролик не успевает сгенерироваться в одном запросе.
 *
 * Здесь только транспорт и разбор ответа: адрес берётся из настроек платформы, соединение идёт
 * проверенным транспортом `web.read` (только https, только публичные адреса), а ключ никогда не
 * покидает запрос к самому сервису.
 */

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_WAIT_MS = 180_000;
const DEFAULT_INTERVAL_MS = 5_000;

/**
 * Адрес Media API по Base URL. `…/api/v1` (и `…/v1`) у polza.ai превращается в `…/api/v1/media`;
 * явный адрес, оканчивающийся на `/media`, используется как есть. `null` — это не Media API,
 * и запрос пойдёт обычным OpenAI-совместимым путём.
 */
export function mediaApiEndpoint(baseUrl: string): string | null {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (/\/media$/i.test(url.pathname)) return trimmed;
  if (!/(^|\.)polza\.ai$/i.test(url.hostname)) return null;
  return trimmed + "/media";
}

export type MediaApiStatus = "pending" | "processing" | "completed" | "failed" | "cancelled";

export type MediaState = {
  id: string;
  status: MediaApiStatus;
  /** Ссылка на готовый файл: у видео — `data.url`. */
  url: string | null;
  error: string | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringOf(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

/**
 * Ответ `POST /media` и `GET /media/{id}` в одном виде. Пустое тело или не-JSON — `null`:
 * вызывающий код сам скажет, что сервис ответил не по контракту.
 */
export function parseMediaState(payload: unknown): MediaState | null {
  const root = asRecord(payload);
  if (!root) return null;
  const data = asRecord(root.data);
  const url = stringOf(data?.url) || stringOf(root.url) || null;
  const rawStatus = stringOf(root.status).toLowerCase();
  const status: MediaApiStatus = rawStatus === "completed" || rawStatus === "failed" || rawStatus === "cancelled" ||
      rawStatus === "processing" || rawStatus === "pending"
    ? rawStatus as MediaApiStatus
    : url ? "completed" : "pending";
  const errorRecord = asRecord(root.error);
  const error = stringOf(errorRecord?.message) || (errorRecord ? "ошибка генерации медиа" : null);
  const id = stringOf(root.id);
  if (!id && !url) return null;
  return { id, status, url, error };
}

/** Текст отказа сервиса: `error.message`, иначе начало тела ответа. */
export function mediaFailureText(payload: unknown, text: string): string {
  const root = asRecord(payload);
  const error = asRecord(root?.error);
  const message = stringOf(error?.message);
  if (message) return message;
  const metadata = asRecord(error?.metadata);
  const raw = stringOf(metadata?.raw);
  if (raw) return raw.slice(0, 300);
  return text.slice(0, 300) || "без объяснения";
}

type MediaResponse = { status: number; payload: unknown; text: string };

async function jsonRequest(input: {
  url: string;
  method: "GET" | "POST";
  key: string;
  body?: string;
  signal?: AbortSignal;
  resolve?: ResolveName;
}): Promise<MediaResponse> {
  const checked = await assertPublicUrl(input.url, input.resolve);
  const signal = input.signal
    ? AbortSignal.any([input.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    : AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await requestPage(checked.url, checked.addresses, signal, {
    method: input.method,
    headers: { authorization: "Bearer " + input.key, "content-type": "application/json", accept: "application/json" },
    ...(input.body ? { body: input.body } : {}),
    maxBytes: MAX_RESPONSE_BYTES,
  });
  const text = response.bytes.toString("utf8");
  let payload: unknown = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  return { status: response.status, payload, text };
}

/** Постановка задачи: `async: true` — дальше ждём результат опросом. */
export async function createMedia(
  baseUrl: string,
  key: string,
  body: Record<string, unknown>,
  options: { signal?: AbortSignal; resolve?: ResolveName } = {},
): Promise<MediaState> {
  const endpoint = mediaApiEndpoint(baseUrl);
  if (!endpoint) throw new Error("Base URL не похож на Media API Polza: нужен …/api/v1 или …/media");
  const response = await jsonRequest({ url: endpoint, method: "POST", key, body: JSON.stringify(body), ...options });
  const ok = response.status >= 200 && response.status < 300;
  if (!ok) throw new Error("медиа-сервис отказал (" + response.status + "): " + mediaFailureText(response.payload, response.text));
  const state = parseMediaState(response.payload);
  if (!state) throw new Error("медиа-сервис ответил не по контракту: " + response.text.slice(0, 200));
  return state;
}

/** Состояние одной задачи. */
export async function mediaState(
  baseUrl: string,
  id: string,
  key: string,
  options: { signal?: AbortSignal; resolve?: ResolveName } = {},
): Promise<MediaState> {
  const endpoint = mediaApiEndpoint(baseUrl);
  if (!endpoint) throw new Error("Base URL не похож на Media API Polza: нужен …/api/v1 или …/media");
  const response = await jsonRequest({ url: endpoint + "/" + encodeURIComponent(id), method: "GET", key, ...options });
  const ok = response.status >= 200 && response.status < 300;
  if (!ok) throw new Error("опрос медиа-задачи отказал (" + response.status + "): " + mediaFailureText(response.payload, response.text));
  const state = parseMediaState(response.payload);
  if (!state) throw new Error("опрос медиа-задачи ответил не по контракту: " + response.text.slice(0, 200));
  return state;
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("ожидание отменено"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("ожидание отменено"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Ожидание результата: опрос раз в 5 секунд (для видео Polza советует 5–10), общий предел — 3
 * минуты. Видео редко укладывается в один запрос, поэтому ожидание здесь, а не в провайдере.
 */
export async function waitMedia(
  baseUrl: string,
  id: string,
  key: string,
  options: { signal?: AbortSignal; resolve?: ResolveName; timeoutMs?: number; intervalMs?: number } = {},
): Promise<MediaState> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await mediaState(baseUrl, id, key, { ...(options.signal ? { signal: options.signal } : {}), ...(options.resolve ? { resolve: options.resolve } : {}) });
    if (state.status === "completed" && state.url) return state;
    if (state.status === "failed" || state.status === "cancelled") {
      throw new Error(state.error ?? ("медиа-задача " + state.status));
    }
    await sleep(Math.min(intervalMs, Math.max(0, deadline - Date.now())), options.signal);
  }
  throw new Error("медиа-задача не завершилась за " + Math.round(timeoutMs / 1000) + " с");
}

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}

/**
 * Кадр «1280x720» → `aspect_ratio` и `resolution`. Media API принимает не пиксели, а пресеты;
 * незнакомое соотношение не отправляем вовсе, чтобы сервис не отказал из-за схемы.
 */
export function mediaVideoFrame(size: string | undefined): { aspectRatio?: string; resolution?: string } {
  const match = /^(\d{2,4})\s*[x×]\s*(\d{2,4})$/i.exec(size?.trim() ?? "");
  if (!match) return {};
  const width = Number(match[1]);
  const height = Number(match[2]);
  const divisor = gcd(width, height) || 1;
  const ratio = width / divisor + ":" + height / divisor;
  const known = new Set(["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"]);
  return {
    ...(known.has(ratio) ? { aspectRatio: ratio } : {}),
    ...(height >= 2000 ? { resolution: "2160p" }
      : height >= 1000 ? { resolution: "1080p" }
      : height >= 700 ? { resolution: "720p" }
      : height >= 560 ? { resolution: "580p" }
      : height >= 470 ? { resolution: "480p" }
      : {}),
  };
}

/** Тело `POST /media` для видео: модель, принудительный async и параметры кадра. */
export function mediaVideoBody(model: string, input: { prompt: string; size?: string; durationSeconds?: number }): Record<string, unknown> {
  const frame = mediaVideoFrame(input.size);
  return {
    model,
    async: true,
    input: {
      prompt: input.prompt,
      ...(input.durationSeconds ? { duration: String(input.durationSeconds) } : {}),
      ...(frame.aspectRatio ? { aspect_ratio: frame.aspectRatio } : {}),
      ...(frame.resolution ? { resolution: frame.resolution } : {}),
    },
  };
}
