import { getPlatformEnv, platformEnvSource, type PlatformEnvSource } from "../platform/platform-env.js";
import { providerErrorMessage } from "./image-generation.js";
import { mediaApiEndpoint, mediaVideoBody, parseMediaState, waitMedia } from "./polza-media.js";
import { assertPublicUrl, requestPage, type ResolveName } from "../web/read-url.js";

/**
 * Генерация видео для проектов — то, что вызывает инструмент `video.generate`
 * (`server/src/tools/video-tools.ts`).
 *
 * Это не модель агента: ролик по описанию делает внешний сервис, а сервер отправляет запрос,
 * получает файл (или ссылку на него) и кладёт байты в бакет платформы. Поэтому переменные свои —
 * `PLATFORM_VIDEO_*`, и включение видео не трогает ни `PLATFORM_AI_*`, ни `PLATFORM_IMAGE_*`.
 *
 * Адрес (`PLATFORM_VIDEO_BASE_URL`) бывает трёх видов, и по виду выбирается формат запроса:
 * - **Media API Polza** (`https://polza.ai/api/v1` или адрес, оканчивающийся на `/media`): задача
 *   ставится через `POST …/media` и ждётся опросом `GET …/media/{id}` — так работает видео у Polza;
 * - **OpenAI-совместимая генерация видео**: адрес `…/v1` (к нему дописывается
 *   `/videos/generations`) или адрес, уже оканчивающийся на `/videos/generations`;
 * - **Cloudflare-подобный шлюз** `…/ai/run`: имя модели дописывается к адресу, как у картинок.
 *
 * Ответ принимается в трёх видах: готовые байты (`video/*`), base64 в JSON (`video`, `b64_json`)
 * или ссылка на файл (`url`), которую сервер скачивает сам — тем же защищённым транспортом, что
 * `web.read`: только https, только публичные адреса, соединение по проверенному адресу.
 *
 * Асинхронные видео-API (задача с `id` и опросом статуса) здесь не поддержаны: инструмент ждёт
 * готовый файл в одном ответе. Если сервис возвращает задачу, отказ говорит об этом прямо, а не
 * выдаёт «видео не получилось».
 */

const KEY_NAMES = ["PLATFORM_VIDEO_KEY_1", "PLATFORM_VIDEO_KEY_2", "PLATFORM_VIDEO_KEY_3"] as const;
const DEFAULT_PROVIDER = "Платформа видео";
const REQUEST_TIMEOUT_MS = 120_000;
const MAX_VIDEO_BYTES = 64 * 1024 * 1024;

export type VideoGenerationConfig = {
  providerName: string;
  baseUrl: string;
  model: string;
  keys: string[];
};

/** Как вызывать сервис: `cloudflare` — `/ai/run/<модель>`, `openai` — `/videos/generations`. */
export type VideoApiStyle = "cloudflare" | "openai" | "media";

/** Без адреса, модели или хотя бы одного ключа генерация видео выключена. */
export function getVideoGenerationConfig(): VideoGenerationConfig | null {
  const baseUrl = getPlatformEnv("PLATFORM_VIDEO_BASE_URL")?.trim();
  const model = getPlatformEnv("PLATFORM_VIDEO_MODEL")?.trim();
  if (!baseUrl || !model) return null;
  const keys: string[] = [];
  for (const name of KEY_NAMES) {
    const value = getPlatformEnv(name)?.trim();
    if (value && !keys.includes(value)) keys.push(value);
  }
  if (!keys.length) return null;
  return {
    providerName: getPlatformEnv("PLATFORM_VIDEO_PROVIDER")?.trim() || DEFAULT_PROVIDER,
    baseUrl,
    model,
    keys,
  };
}

/** Состояние генерации видео для внешней админки. Ключи не возвращаются даже замаскированными. */
export type VideoGenerationStatus = {
  configured: boolean;
  baseUrl: string;
  model: string;
  provider: string;
  apiStyle: VideoApiStyle | null;
  hasKey: boolean;
  keyCount: number;
  keySource: PlatformEnvSource;
  sources: {
    baseUrl: PlatformEnvSource;
    model: PlatformEnvSource;
    provider: PlatformEnvSource;
  };
  /** Какие переменные ещё не заданы; пустой список означает, что инструмент готов. */
  missing: string[];
};

export function videoGenerationStatus(): VideoGenerationStatus {
  const baseUrl = getPlatformEnv("PLATFORM_VIDEO_BASE_URL")?.trim() ?? "";
  const model = getPlatformEnv("PLATFORM_VIDEO_MODEL")?.trim() ?? "";
  const provider = getPlatformEnv("PLATFORM_VIDEO_PROVIDER")?.trim() || DEFAULT_PROVIDER;
  const keySources = KEY_NAMES.map(name => platformEnvSource(name)).filter(source => source !== "none");
  const keySource: PlatformEnvSource = keySources.includes("panel")
    ? "panel"
    : keySources.includes("environment") ? "environment" : "none";
  const missing: string[] = [];
  if (!baseUrl) missing.push("PLATFORM_VIDEO_BASE_URL");
  if (!model) missing.push("PLATFORM_VIDEO_MODEL");
  if (!keySources.length) missing.push("PLATFORM_VIDEO_KEY_1");
  return {
    configured: missing.length === 0,
    baseUrl,
    model,
    provider,
    apiStyle: baseUrl ? videoApiStyle(baseUrl) : null,
    hasKey: keySources.length > 0,
    keyCount: keySources.length,
    keySource,
    sources: {
      baseUrl: platformEnvSource("PLATFORM_VIDEO_BASE_URL"),
      model: platformEnvSource("PLATFORM_VIDEO_MODEL"),
      provider: platformEnvSource("PLATFORM_VIDEO_PROVIDER"),
    },
    missing,
  };
}

/** Строка для лога старта: отвечает на «почему video.generate отказывает». */
export function describeVideoGeneration() {
  const config = getVideoGenerationConfig();
  if (!config) return "генерация видео: PLATFORM_VIDEO_* не заданы, инструмент video.generate отвечает отказом";
  return "генерация видео: " + config.providerName + " (" + config.model + "), ключей " + config.keys.length;
}

function trimSlashes(value: string) {
  return value.trim().replace(/\/+$/, "");
}

export function videoApiStyle(baseUrl: string): VideoApiStyle {
  if (mediaApiEndpoint(baseUrl)) return "media";
  return /\/ai\/run$/i.test(trimSlashes(baseUrl)) ? "cloudflare" : "openai";
}

/** Полный адрес запроса: у Cloudflare — адрес плюс имя модели, у OpenAI — адрес генерации. */
export function videoEndpoint(baseUrl: string, model: string): string {
  const base = trimSlashes(baseUrl);
  const media = mediaApiEndpoint(base);
  if (media) return media;
  if (videoApiStyle(base) === "cloudflare") return base + "/" + model.trim().replace(/^\/+/, "");
  if (/\/videos\/generations$/i.test(base)) return base;
  return base + "/videos/generations";
}

export type VideoSize = { width: number; height: number };

/** «1280x720» — кадр в том виде, в каком его понимает сервис видео. */
export function parseVideoSize(value: string | undefined): VideoSize | null {
  const match = /^(\d{2,4})\s*[x×]\s*(\d{2,4})$/i.exec(value?.trim() ?? "");
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 256 || width > 3840 || height < 256 || height > 2160) return null;
  return { width, height };
}

export type VideoRequest = { prompt: string; size?: string; durationSeconds?: number };

/** Тело запроса: у Cloudflare-подобного шлюза только описание, у OpenAI-совместимого — модель и параметры. */
export function videoRequestBody(style: VideoApiStyle, model: string, request: VideoRequest): Record<string, unknown> {
  // Media API принимает не пиксели, а пресеты: соотношение сторон и разрешение.
  if (style === "media") return mediaVideoBody(model, request);
  const size = parseVideoSize(request.size);
  if (style === "cloudflare") {
    return {
      prompt: request.prompt,
      ...(size ? { width: size.width, height: size.height } : {}),
      ...(request.durationSeconds ? { duration: request.durationSeconds } : {}),
    };
  }
  return {
    model,
    prompt: request.prompt,
    ...(request.size ? { size: request.size } : {}),
    ...(request.durationSeconds ? { duration: request.durationSeconds } : {}),
  };
}

export type GeneratedVideo = { bytes: Buffer; contentType: string };

/** Тип ролика по первым байтам: сервисы отдают файл без имени типа. */
export function sniffVideoType(bytes: Buffer): string | null {
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString("latin1") === "ftyp") {
    const brand = bytes.subarray(8, 12).toString("latin1");
    return brand.startsWith("qt") ? "video/quicktime" : "video/mp4";
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBM") {
    return "video/webm";
  }
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString("latin1") === "OggS") return "video/ogg";
  return null;
}

/** Расширение файла по типу ролика. */
export function videoFileExtension(contentType: string) {
  if (/webm/i.test(contentType)) return ".webm";
  if (/quicktime/i.test(contentType)) return ".mov";
  if (/ogg/i.test(contentType)) return ".ogv";
  return ".mp4";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringOf(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function base64Payload(payload: unknown): string | null {
  const root = asRecord(payload);
  if (!root) return null;
  if (stringOf(root.video)) return stringOf(root.video);
  if (stringOf(root.b64_json)) return stringOf(root.b64_json);
  const data = Array.isArray(root.data) ? asRecord(root.data[0]) : null;
  if (stringOf(data?.b64_json)) return stringOf(data?.b64_json);
  if (stringOf(data?.video)) return stringOf(data?.video);
  const output = asRecord(root.output);
  if (stringOf(output?.video)) return stringOf(output?.video);
  return null;
}

function urlPayload(payload: unknown): string | null {
  const root = asRecord(payload);
  if (!root) return null;
  for (const key of ["url", "video_url", "output_url"]) {
    const value = stringOf(root[key]);
    if (/^https?:\/\//i.test(value)) return value;
  }
  const data = Array.isArray(root.data) ? asRecord(root.data[0]) : null;
  for (const key of ["url", "video_url"]) {
    const value = stringOf(data?.[key]);
    if (/^https?:\/\//i.test(value)) return value;
  }
  const output = asRecord(root.output);
  for (const key of ["url", "video_url"]) {
    const value = stringOf(output?.[key]);
    if (/^https?:\/\//i.test(value)) return value;
  }
  const rawOutput = stringOf(root.output);
  if (/^https?:\/\//i.test(rawOutput)) return rawOutput;
  return null;
}

function decodeBase64(value: string): Buffer {
  const body = value.trimStart().startsWith("data:") && value.includes(",") ? value.slice(value.indexOf(",") + 1) : value;
  return Buffer.from(body, "base64");
}

export type ParsedVideo = { kind: "bytes"; bytes: Buffer; contentType: string } | { kind: "url"; url: string };

/**
 * Ответ сервиса → байты ролика или ссылка на него. Ошибка приходит тем же путём (телом ответа),
 * поэтому читается здесь же — иначе JSON с отказом превратился бы в «видео» из нуля байт.
 */
export function parseVideoResponse(contentType: string | null, bytes: Buffer): ParsedVideo {
  const type = (contentType ?? "").split(";")[0].trim().toLowerCase();
  if (type.startsWith("video/")) {
    if (!bytes.length) throw new Error("сервис вернул пустое видео");
    return { kind: "bytes", bytes, contentType: sniffVideoType(bytes) ?? type };
  }
  if (type.startsWith("image/")) {
    throw new Error("сервис вернул изображение вместо видео — проверьте модель и поле запроса");
  }
  const text = bytes.toString("utf8").trim();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error("ответ сервиса — не видео и не JSON: " + text.slice(0, 200));
  }
  const failure = providerErrorMessage(payload);
  const encoded = base64Payload(payload);
  if (encoded) {
    if (failure) throw new Error(failure);
    const video = decodeBase64(encoded);
    if (!video.length) throw new Error("сервис вернул пустое видео");
    return { kind: "bytes", bytes: video, contentType: sniffVideoType(video) ?? "video/mp4" };
  }
  if (failure) throw new Error(failure);
  const url = urlPayload(payload);
  if (url) return { kind: "url", url };
  const root = asRecord(payload);
  const job = stringOf(root?.id) || stringOf(root?.status);
  if (job) {
    throw new Error(
      "сервис вернул задачу генерации (" + job + "), а не готовое видео: асинхронные видео-API пока не поддерживаются — " +
        "нужен шлюз, который отдаёт файл или ссылку сразу",
    );
  }
  throw new Error("в ответе сервиса нет видео");
}

export type VideoAttempt = { status: number; contentType: string | null; bytes: Buffer };

/** Отправка одного запроса. Отделено от разбора ответа, чтобы тест шёл без сети. */
export type VideoSend = (input: { url: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<VideoAttempt>;

export type VideoGenerationDeps = {
  send?: VideoSend;
  resolve?: ResolveName;
  /** Скачивание ролика по ссылке; в тестах подменяется, чтобы не ходить в сеть. */
  download?: (url: string, signal?: AbortSignal) => Promise<GeneratedVideo>;
  /** Ожидание медиа-задачи (Media API Polza); в тестах подменяется, чтобы не ждать вживую. */
  waitMedia?: (input: { baseUrl: string; id: string; key: string; signal?: AbortSignal }) => Promise<{ url: string }>;
};

export type GenerateVideoOptions = { prompt: string; size?: string; durationSeconds?: number; signal?: AbortSignal };

export type GeneratedVideoInfo = GeneratedVideo & { providerName: string; model: string; keyIndex: number };

async function sendViaTransport(input: { url: string; headers: Record<string, string>; body: string; signal?: AbortSignal; resolve?: ResolveName }): Promise<VideoAttempt> {
  const checked = await assertPublicUrl(input.url, input.resolve);
  const signal = input.signal
    ? AbortSignal.any([input.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    : AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await requestPage(checked.url, checked.addresses, signal, {
    method: "POST",
    headers: input.headers,
    body: input.body,
    maxBytes: MAX_VIDEO_BYTES,
  });
  if (response.oversized) throw new Error("ответ сервиса больше лимита " + Math.round(MAX_VIDEO_BYTES / (1024 * 1024)) + " МБ");
  const raw = response.headers["content-type"];
  return {
    status: response.status,
    contentType: Array.isArray(raw) ? raw[0] ?? null : raw ?? null,
    bytes: response.bytes,
  };
}

/** Скачивание готового ролика по ссылке: только публичный https и ограничение размера. */
export async function downloadVideo(url: string, signal?: AbortSignal, resolve?: ResolveName): Promise<GeneratedVideo> {
  const checked = await assertPublicUrl(url, resolve);
  const combined = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    : AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await requestPage(checked.url, checked.addresses, combined, { maxBytes: MAX_VIDEO_BYTES });
  if (response.oversized) throw new Error("видео по ссылке больше лимита " + Math.round(MAX_VIDEO_BYTES / (1024 * 1024)) + " МБ");
  if (response.status < 200 || response.status >= 300) throw new Error("ссылка на видео ответила HTTP " + response.status);
  if (!response.bytes.length) throw new Error("по ссылке пришёл пустой файл");
  const raw = response.headers["content-type"];
  const headerType = (Array.isArray(raw) ? raw[0] : raw) ?? "";
  return {
    bytes: response.bytes,
    contentType: sniffVideoType(response.bytes) ?? (headerType.startsWith("video/") ? headerType.split(";")[0].trim() : "video/mp4"),
  };
}

/** Повторять с другим ключом есть смысл только на отказе доступа, лимите и сбое сервиса. */
function keySwitchable(status: number) {
  return status === 0 || status === 401 || status === 403 || status === 429 || status >= 500;
}

function failureText(attempt: VideoAttempt) {
  const text = attempt.bytes.toString("utf8").trim();
  try {
    return providerErrorMessage(JSON.parse(text)) ?? (text.slice(0, 300) || "без объяснения");
  } catch {
    return text.slice(0, 300) || "без объяснения";
  }
}

/**
 * Ролик по описанию. Ключи перебираются по порядку: отказ доступа, лимит и сбой сервиса
 * переводят запрос к следующему, а ошибка формата (400/404/422) — это ошибка запроса или имени
 * модели, и другой ключ её не исправит.
 */
export async function generateVideo(
  config: VideoGenerationConfig,
  options: GenerateVideoOptions,
  deps: VideoGenerationDeps = {},
): Promise<GeneratedVideoInfo> {
  const send = deps.send ?? (input => sendViaTransport({ ...input, resolve: deps.resolve }));
  const download = deps.download ?? ((url, signal) => downloadVideo(url, signal, deps.resolve));
  const style = videoApiStyle(config.baseUrl);
  const url = videoEndpoint(config.baseUrl, config.model);
  const body = JSON.stringify(videoRequestBody(style, config.model, options));
  const failures: string[] = [];
  for (const [index, key] of config.keys.entries()) {
    const attempt = await send({ url, headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body, signal: options.signal });
    const ok = attempt.status >= 200 && attempt.status < 300;
    console.log("[video] " + config.model + " -> " + attempt.status + " key=#" + (index + 1) + (ok ? " bytes=" + attempt.bytes.length : ""));
    if (ok) {
      if (style === "media") {
        // Polza ставит задачу в очередь: сначала id, потом ожидание и ссылка на файл.
        const text = attempt.bytes.toString("utf8");
        let payload: unknown = null;
        try {
          payload = JSON.parse(text);
        } catch {
          payload = null;
        }
        const state = parseMediaState(payload);
        if (!state) throw new Error("медиа-сервис ответил не по контракту: " + text.slice(0, 200));
        if (state.status === "failed" || state.status === "cancelled") {
          throw new Error(state.error ?? "медиа-задача завершилась ошибкой");
        }
        let mediaUrl = state.url;
        if (!mediaUrl) {
          if (!state.id) throw new Error("медиа-задача без id и без ссылки: дождаться результата невозможно");
          const wait = deps.waitMedia ?? (input => waitMedia(input.baseUrl, input.id, input.key, {
            ...(input.signal ? { signal: input.signal } : {}),
            ...(deps.resolve ? { resolve: deps.resolve } : {}),
          }));
          const finished = await wait({ baseUrl: config.baseUrl, id: state.id, key, ...(options.signal ? { signal: options.signal } : {}) });
          mediaUrl = finished.url;
        }
        if (!mediaUrl) throw new Error("медиа-задача завершилась без ссылки на видео");
        const video = await download(mediaUrl, options.signal);
        return { ...video, providerName: config.providerName, model: config.model, keyIndex: index };
      }
      const parsed = parseVideoResponse(attempt.contentType, attempt.bytes);
      const video = parsed.kind === "bytes" ? parsed : await download(parsed.url, options.signal);
      return { ...video, providerName: config.providerName, model: config.model, keyIndex: index };
    }
    const reason = failureText(attempt);
    if (!keySwitchable(attempt.status)) {
      throw new Error("сервис генерации видео отказал (" + attempt.status + "): " + reason);
    }
    failures.push("ключ #" + (index + 1) + " → " + attempt.status + ": " + reason);
  }
  throw new Error("ни один ключ генерации видео не подошёл: " + failures.join("; "));
}
