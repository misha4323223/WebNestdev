import { getPlatformEnv, platformEnvSource, type PlatformEnvSource } from "../platform/platform-env.js";
import { assertPublicUrl, requestPage, type ResolveName } from "../web/read-url.js";

/**
 * Генерация изображений для проектов — то, что вызывает инструмент `image.generate`
 * (`server/src/tools/image-tools.ts`).
 *
 * Это не модель агента и не провайдер разговора: картинку по текстовому описанию рисует внешний
 * сервис, а сервер отправляет запрос и кладёт готовый файл в проект. Поэтому и переменные свои —
 * `PLATFORM_IMAGE_*`. Включение генерации не трогает ни один набор `PLATFORM_AI_*`: бесплатная
 * модель тарифа и платная модель платформы остаются теми же.
 *
 * Адрес (`PLATFORM_IMAGE_BASE_URL`) бывает двух видов, и по виду выбирается формат запроса:
 * - **Cloudflare Workers AI**: `https://api.cloudflare.com/client/v4/accounts/<Account ID>/ai/run` —
 *   имя модели дописывается к адресу (`@cf/black-forest-labs/flux-1-schnell`), ответ приходит
 *   либо JSON-ом с base64 (`result.image`), либо, у `stable-diffusion-*`, готовыми байтами PNG;
 * - **OpenAI-совместимая генерация картинок**: адрес `…/v1` (к нему дописывается
 *   `/images/generations`) или адрес, уже оканчивающийся на `/images/generations`.
 *
 * Ключи читаются через `getPlatformEnv`, поэтому их можно положить и в окружение выкатки, и в
 * панель «Ключи сервера» — значение из панели важнее и подхватывается без перезапуска. Ключей до
 * трёх: когда первый упирается в лимит аккаунта, запрос уходит к следующему.
 *
 * Запрос идёт тем же защищённым транспортом, что `web.read`/`net.request`: только https, только
 * публичные адреса, соединение по проверенному адресу (DNS при соединении не спрашивается).
 * Адрес берётся из настроек платформы, а не из аргументов инструмента, — модель не может отправить
 * ключ платформы на произвольный хост.
 */

const KEY_NAMES = ["PLATFORM_IMAGE_KEY_1", "PLATFORM_IMAGE_KEY_2", "PLATFORM_IMAGE_KEY_3"] as const;
/** Ключи резервной модели: отдельные, потому что это другой аккаунт или другой сервис. */
const FALLBACK_KEY_NAMES = [
  "PLATFORM_IMAGE_FALLBACK_KEY_1",
  "PLATFORM_IMAGE_FALLBACK_KEY_2",
  "PLATFORM_IMAGE_FALLBACK_KEY_3",
] as const;
const DEFAULT_PROVIDER = "Cloudflare Workers AI";
const FALLBACK_DEFAULT_PROVIDER = "резервный сервис изображений";

/** Имена переменных одной точки входа: основная модель и резерв устроены одинаково. */
type ImageConfigNames = {
  baseUrl: string;
  model: string;
  provider: string;
  keys: readonly string[];
  defaultProvider: string;
};

const PRIMARY_NAMES: ImageConfigNames = {
  baseUrl: "PLATFORM_IMAGE_BASE_URL",
  model: "PLATFORM_IMAGE_MODEL",
  provider: "PLATFORM_IMAGE_PROVIDER",
  keys: KEY_NAMES,
  defaultProvider: DEFAULT_PROVIDER,
};

const FALLBACK_NAMES: ImageConfigNames = {
  baseUrl: "PLATFORM_IMAGE_FALLBACK_BASE_URL",
  model: "PLATFORM_IMAGE_FALLBACK_MODEL",
  provider: "PLATFORM_IMAGE_FALLBACK_PROVIDER",
  keys: FALLBACK_KEY_NAMES,
  defaultProvider: FALLBACK_DEFAULT_PROVIDER,
};
const REQUEST_TIMEOUT_MS = 90_000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export type ImageGenerationConfig = {
  providerName: string;
  baseUrl: string;
  model: string;
  keys: string[];
};

/** Как вызывать сервис: `cloudflare` — `/ai/run/<модель>`, `openai` — `/images/generations`. */
export type ImageApiStyle = "cloudflare" | "openai";

/**
 * Настроен ли инструмент целиком. Без адреса, модели или хотя бы одного ключа генерация выключена:
 * инструмент отвечает отказом с именами недостающих переменных, а не пустой картинкой.
 */
function keysOf(names: readonly string[]) {
  const keys: string[] = [];
  for (const name of names) {
    const value = getPlatformEnv(name)?.trim();
    if (value && !keys.includes(value)) keys.push(value);
  }
  return keys;
}

function readImageConfig(names: ImageConfigNames): ImageGenerationConfig | null {
  const baseUrl = getPlatformEnv(names.baseUrl)?.trim();
  const model = getPlatformEnv(names.model)?.trim();
  if (!baseUrl || !model) return null;
  const keys = keysOf(names.keys);
  if (!keys.length) return null;
  return {
    providerName: getPlatformEnv(names.provider)?.trim() || names.defaultProvider,
    baseUrl,
    model,
    keys,
  };
}

export function getImageGenerationConfig(): ImageGenerationConfig | null {
  return readImageConfig(PRIMARY_NAMES);
}

/**
 * Резервная модель изображений. Основная может быть бесплатной и иногда не отвечать; резерв
 * включается только тогда, когда основная отказала целиком (все её ключи), и пользователь
 * получает ту же картинку за те же кредиты — модель не меняет цену.
 */
export function getImageFallbackConfig(): ImageGenerationConfig | null {
  return readImageConfig(FALLBACK_NAMES);
}

export type ImageGenerationChain = { primary: ImageGenerationConfig; fallback: ImageGenerationConfig | null };

/** Основная модель и резерв вместе: `fallback: null` — обычная работа без переключения. */
export function getImageGenerationChain(): ImageGenerationChain | null {
  const primary = getImageGenerationConfig();
  if (!primary) return null;
  return { primary, fallback: getImageFallbackConfig() };
}

/** Затронут ли резерв вообще: админка не показывает пустую точку входа. */
function fallbackTouched() {
  return Boolean(
    getPlatformEnv(FALLBACK_NAMES.baseUrl)?.trim() || getPlatformEnv(FALLBACK_NAMES.model)?.trim(),
  );
}

/**
 * Состояние генерации изображений для внешней админки. Ключи сюда не попадают даже
 * замаскированными: администратору нужно видеть, задан ли ключ и откуда он взят, а не секрет.
 */
export type ImageEndpointStatus = {
  configured: boolean;
  baseUrl: string;
  model: string;
  provider: string;
  apiStyle: ImageApiStyle | null;
  hasKey: boolean;
  keyCount: number;
  keySource: PlatformEnvSource;
  sources: {
    baseUrl: PlatformEnvSource;
    model: PlatformEnvSource;
    provider: PlatformEnvSource;
  };
  /** Какие переменные ещё не заданы; пустой список означает, что точка входа готова. */
  missing: string[];
};

/** Короткий вид резерва для внешней админки: без лишних полей и без секретов. */
export type ImageFallbackStatus = {
  baseUrl: string;
  model: string;
  provider: string;
  hasKey: boolean;
  keyCount: number;
  keySource: PlatformEnvSource;
};

export type ImageGenerationStatus = ImageEndpointStatus & {
  /** Резервная модель; `null` — не заданы ни адрес, ни модель резерва. */
  fallback: ImageFallbackStatus | null;
};

function endpointStatus(names: ImageConfigNames): ImageEndpointStatus {
  const baseUrl = getPlatformEnv(names.baseUrl)?.trim() ?? "";
  const model = getPlatformEnv(names.model)?.trim() ?? "";
  const provider = getPlatformEnv(names.provider)?.trim() || names.defaultProvider;
  const keySources = names.keys.map(name => platformEnvSource(name)).filter(source => source !== "none");
  const keySource: PlatformEnvSource = keySources.includes("panel")
    ? "panel"
    : keySources.includes("environment") ? "environment" : "none";
  const missing: string[] = [];
  if (!baseUrl) missing.push(names.baseUrl);
  if (!model) missing.push(names.model);
  if (!keySources.length) missing.push(names.keys[0]!);
  return {
    configured: missing.length === 0,
    baseUrl,
    model,
    provider,
    apiStyle: baseUrl ? imageApiStyle(baseUrl) : null,
    hasKey: keySources.length > 0,
    keyCount: keySources.length,
    keySource,
    sources: {
      baseUrl: platformEnvSource(names.baseUrl),
      model: platformEnvSource(names.model),
      provider: platformEnvSource(names.provider),
    },
    missing,
  };
}

function fallbackStatus(): ImageFallbackStatus | null {
  if (!fallbackTouched()) return null;
  const status = endpointStatus(FALLBACK_NAMES);
  return {
    baseUrl: status.baseUrl,
    model: status.model,
    provider: status.provider,
    hasKey: status.hasKey,
    keyCount: status.keyCount,
    keySource: status.keySource,
  };
}

export function imageGenerationStatus(): ImageGenerationStatus {
  return {
    ...endpointStatus(PRIMARY_NAMES),
    fallback: fallbackStatus(),
  };
}

/** Строка для лога старта: одна строка отвечает на «почему image.generate отказывает». */
export function describeImageGeneration() {
  const config = getImageGenerationConfig();
  if (!config) return "генерация изображений: PLATFORM_IMAGE_* не заданы, инструмент image.generate отвечает отказом";
  const fallback = getImageFallbackConfig();
  return "генерация изображений: " + config.providerName + " (" + config.model + "), ключей " + config.keys.length +
    (fallback ? "; резерв " + fallback.providerName + " (" + fallback.model + "), ключей " + fallback.keys.length : "; резерва нет");
}

function trimSlashes(value: string) {
  return value.trim().replace(/\/+$/, "");
}

export function imageApiStyle(baseUrl: string): ImageApiStyle {
  return /\/ai\/run$/i.test(trimSlashes(baseUrl)) ? "cloudflare" : "openai";
}

/** Полный адрес запроса: у Cloudflare — адрес плюс имя модели, у OpenAI — адрес генерации. */
export function imageEndpoint(baseUrl: string, model: string): string {
  const base = trimSlashes(baseUrl);
  if (imageApiStyle(base) === "cloudflare") return base + "/" + model.trim().replace(/^\/+/, "");
  if (/\/images\/generations$/i.test(base)) return base;
  return base + "/images/generations";
}

export type ImageSize = { width: number; height: number };

/** «1024x1024» (и «×» тоже) — размер в том виде, в каком его понимает сервис картинок. */
export function parseImageSize(value: string | undefined): ImageSize | null {
  const match = /^(\d{2,4})\s*[x×]\s*(\d{2,4})$/i.exec(value?.trim() ?? "");
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 256 || width > 2048 || height < 256 || height > 2048) return null;
  return { width, height };
}

export type ImageRequest = { prompt: string; size?: string; negativePrompt?: string };

/**
 * Тело запроса. У Cloudflare поле «размер» уходит только тем моделям, чья схема его знает: Flux
 * рисует фиксированный кадр, и лишнее поле для него — отказ схемы, а не подсказка.
 */
export function imageRequestBody(style: ImageApiStyle, model: string, request: ImageRequest): Record<string, unknown> {
  const size = parseImageSize(request.size);
  if (style === "cloudflare") {
    const knowsSize = !/flux/i.test(model);
    return {
      prompt: request.prompt,
      ...(knowsSize && size ? { width: size.width, height: size.height } : {}),
      ...(knowsSize && request.negativePrompt ? { negative_prompt: request.negativePrompt } : {}),
    };
  }
  return {
    model,
    prompt: request.prompt,
    n: 1,
    ...(request.size ? { size: request.size } : {}),
    response_format: "b64_json",
  };
}

export type GeneratedImage = { bytes: Buffer; contentType: string };

/** Тип картинки по первым байтам: сервисы вроде Cloudflare отдают base64 без имени типа. */
export function sniffImageType(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/** Расширение файла по типу картинки: у сервисов без имени типа оно берётся из самих байтов. */
export function imageFileExtension(contentType: string) {
  if (/jpe?g/i.test(contentType)) return ".jpg";
  if (/webp/i.test(contentType)) return ".webp";
  return ".png";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/** Текст отказа провайдера: у Cloudflare это `errors[0].message`, у OpenAI-совместимых — `error.message`. */
export function providerErrorMessage(payload: unknown): string | null {
  const root = asRecord(payload);
  if (!root) return null;
  const errors = Array.isArray(root.errors) ? root.errors : [];
  const first = asRecord(errors[0]);
  if (typeof first?.message === "string" && first.message.trim()) return first.message.trim();
  const error = asRecord(root.error);
  if (typeof error?.message === "string" && error.message.trim()) return error.message.trim();
  if (typeof root.message === "string" && root.message.trim() && root.success !== true) return root.message.trim();
  if (root.success === false) return "сервис ответил success: false";
  return null;
}

function base64Payload(payload: unknown): string | null {
  const root = asRecord(payload);
  if (!root) return null;
  const result = asRecord(root.result);
  if (typeof result?.image === "string") return result.image;
  if (typeof root.image === "string") return root.image;
  const data = Array.isArray(root.data) ? asRecord(root.data[0]) : null;
  if (typeof data?.b64_json === "string") return data.b64_json;
  if (typeof root.b64_json === "string") return root.b64_json;
  return null;
}

function decodeBase64(value: string): Buffer {
  const body = value.includes(",") && value.trimStart().startsWith("data:") ? value.slice(value.indexOf(",") + 1) : value;
  return Buffer.from(body, "base64");
}

/**
 * Ответ сервиса → байты картинки. Ошибка приходит тем же путём (телом ответа), поэтому читается
 * здесь же — иначе JSON с отказом превратился бы в «картинку» из нуля байт.
 */
export function parseImageResponse(contentType: string | null, bytes: Buffer): GeneratedImage {
  const type = (contentType ?? "").split(";")[0].trim().toLowerCase();
  if (type.startsWith("image/")) {
    if (!bytes.length) throw new Error("сервис вернул пустое изображение");
    return { bytes, contentType: sniffImageType(bytes) ?? type };
  }
  const text = bytes.toString("utf8").trim();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error("ответ сервиса — не изображение и не JSON: " + text.slice(0, 200));
  }
  const failure = providerErrorMessage(payload);
  const encoded = base64Payload(payload);
  if (!encoded) {
    const root = asRecord(payload);
    const first = Array.isArray(root?.data) ? asRecord(root.data[0]) : null;
    if (typeof first?.url === "string" && first.url.trim()) {
      throw new Error("сервис вернул ссылку на картинку, а не сами байты (response_format b64_json не поддержан)");
    }
    throw new Error(failure ?? "в ответе сервиса нет изображения");
  }
  if (failure) throw new Error(failure);
  const image = decodeBase64(encoded);
  if (!image.length) throw new Error("сервис вернул пустое изображение");
  return { bytes: image, contentType: sniffImageType(image) ?? "image/png" };
}

export type ImageAttempt = { status: number; contentType: string | null; bytes: Buffer };

/** Отправка одного запроса. Отделено от разбора ответа, чтобы тест шёл без сети. */
export type ImageSend = (input: { url: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<ImageAttempt>;

export type ImageGenerationDeps = { send?: ImageSend; resolve?: ResolveName };

export type GenerateImageOptions = { prompt: string; size?: string; negativePrompt?: string; signal?: AbortSignal };

export type ImageSource = "primary" | "fallback";

export type GeneratedImageInfo = GeneratedImage & {
  providerName: string;
  model: string;
  keyIndex: number;
  source: ImageSource;
};

async function sendViaTransport(input: { url: string; headers: Record<string, string>; body: string; signal?: AbortSignal; resolve?: ResolveName }): Promise<ImageAttempt> {
  const checked = await assertPublicUrl(input.url, input.resolve);
  const signal = input.signal
    ? AbortSignal.any([input.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    : AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await requestPage(checked.url, checked.addresses, signal, {
    method: "POST",
    headers: input.headers,
    body: input.body,
    maxBytes: MAX_IMAGE_BYTES,
  });
  if (response.oversized) throw new Error("ответ сервиса больше лимита " + Math.round(MAX_IMAGE_BYTES / (1024 * 1024)) + " МБ");
  const raw = response.headers["content-type"];
  return {
    status: response.status,
    contentType: Array.isArray(raw) ? raw[0] ?? null : raw ?? null,
    bytes: response.bytes,
  };
}

/** Повторять с другим ключом есть смысл только на отказе доступа, лимите и сбое сервиса. */
function keySwitchable(status: number) {
  return status === 0 || status === 401 || status === 403 || status === 429 || status >= 500;
}

function failureText(attempt: ImageAttempt) {
  const text = attempt.bytes.toString("utf8").trim();
  try {
    return providerErrorMessage(JSON.parse(text)) ?? text.slice(0, 300) ?? "без объяснения";
  } catch {
    return text.slice(0, 300) || "без объяснения";
  }
}

/**
 * Картинка по описанию. Ключи перебираются по порядку, пока один не ответит: отказ доступа,
 * лимит частоты и сбой сервиса переводят запрос к следующему, а ошибка формата (400/404/422) —
 * это ошибка запроса или имени модели, и другой ключ её не исправит.
 */
export async function generateImage(
  config: ImageGenerationConfig,
  options: GenerateImageOptions,
  deps: ImageGenerationDeps = {},
): Promise<GeneratedImageInfo> {
  const send = deps.send ?? (input => sendViaTransport({ ...input, resolve: deps.resolve }));
  const style = imageApiStyle(config.baseUrl);
  const url = imageEndpoint(config.baseUrl, config.model);
  const body = JSON.stringify(imageRequestBody(style, config.model, options));
  const failures: string[] = [];
  for (const [index, key] of config.keys.entries()) {
    const attempt = await send({ url, headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body, signal: options.signal });
    const ok = attempt.status >= 200 && attempt.status < 300;
    console.log("[image] " + config.model + " -> " + attempt.status + " key=#" + (index + 1) + (ok ? " bytes=" + attempt.bytes.length : ""));
    if (ok) {
      return {
        ...parseImageResponse(attempt.contentType, attempt.bytes),
        providerName: config.providerName,
        model: config.model,
        keyIndex: index,
        source: "primary",
      };
    }
    const reason = failureText(attempt);
    if (!keySwitchable(attempt.status)) {
      throw new ImageServiceError("сервис генерации отказал (" + attempt.status + "): " + reason, attempt.status);
    }
    failures.push("ключ #" + (index + 1) + " → " + attempt.status + ": " + reason);
  }
  throw new Error("ни один ключ генерации изображений не подошёл: " + failures.join("; "));
}

export type GenerateImageResult = GeneratedImageInfo & { fallbackUsed: boolean };

/** Ошибка сервиса с кодом ответа: по коду решается, есть ли смысл пробовать резерв. */
export class ImageServiceError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ImageServiceError";
    this.status = status;
  }
}

/** Ошибка запроса (400/404/422): проблема в адресе или имени модели, резерв её не исправит. */
const STOP_FALLBACK_STATUSES = new Set([400, 404, 422]);

export function stopsImageFallback(error: unknown): boolean {
  return error instanceof ImageServiceError && STOP_FALLBACK_STATUSES.has(error.status);
}

/**
 * Картинка с резервом: сначала основная модель, при её полном отказе — резервная. Ошибка формата
 * (неверное имя модели, 400) резерв тоже не исправит, но переключение всё равно пробуется:
 * у резерва своя модель и свой адрес, и отказ основной — это ровно тот случай, ради которого
 * резерв и задан. Если не подошёл и он, ошибка резерва — окончательная.
 */
export async function generateImageWithFallback(
  chain: ImageGenerationChain,
  options: GenerateImageOptions,
  deps: ImageGenerationDeps = {},
): Promise<GenerateImageResult> {
  try {
    return { ...(await generateImage(chain.primary, options, deps)), source: "primary", fallbackUsed: false };
  } catch (error) {
    const primaryReason = error instanceof Error ? error.message : String(error);
    if (!chain.fallback) throw error;
    if (stopsImageFallback(error)) throw error;
    const summary = primaryReason.replace(/\s+/g, " ").trim().slice(0, 200);
    console.log("[image] основной сервис недоступен (" + summary + "), пробую резерв " + chain.fallback.providerName);
    try {
      return { ...(await generateImage(chain.fallback, options, deps)), source: "fallback", fallbackUsed: true };
    } catch (fallbackError) {
      const fallbackReason = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
      throw new Error("основной сервис: " + primaryReason + " ; резерв (" + chain.fallback.providerName + "): " + fallbackReason);
    }
  }
}
