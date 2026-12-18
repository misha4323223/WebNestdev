/**
 * Список видео-моделей для админки: то, из чего администратор выбирает в выпадающем списке,
 * вместо того чтобы вписывать идентификатор модели по памяти.
 *
 * Каталог берётся у самого сервиса (`GET …/models`), а не хранится у нас: провайдер добавляет и
 * убирает модели, и зашитый список устарел бы через месяц. У Polza общий каталог отдаёт и видео,
 * если попросить `?type=video`; если фильтр не сработал, в ответе будет предупреждение, а не
 * пустой список без объяснений.
 *
 * Рядом с идентификатором возвращается цена за секунду и рекомендованная ставка в кредитах:
 * администратор сразу видит, во сколько обойдётся модель, и не выставляет цену ниже себестоимости.
 *
 * Когда каталог недоступен (сеть, чужой адрес, ошибка формата), остаётся короткий список известных
 * моделей Polza с ценами на 29.11.2026: он нужен, чтобы выбор работал даже без ответа каталога.
 * Цены в нём — ориентир, а не гарантия; перед сменой модели их стоит сверить с каталогом.
 */

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/**
 * 1 кредит ≈ 0,198 ₽: 5 000 кредитов за 990 ₽. Пул «Плюса» вырос до 8 000, то есть кредит стоит
 * ≈ 0,141 ₽; значение оставлено прежним, пока ставка видео не пересмотрена (см. video-credits.ts).
 */
export const RUB_PER_CREDIT = 0.198;

export type VideoModelOption = {
  id: string;
  name: string;
  /** Цена сервиса за секунду ролика в рублях; `null` — каталог её не назвал. */
  pricePerSecond: number | null;
  /** Ставка в кредитах, при которой платформа не уходит в убыток. */
  recommendedCreditsPerSecond: number | null;
  source: "catalog" | "known";
};

export type VideoModelCatalog = {
  models: VideoModelOption[];
  /** Почему список может быть неполным; `null` — каталог ответил и всё разобрано. */
  warning: string | null;
  /** Откуда взяты модели: живой каталог, известный список или оба. */
  source: "catalog" | "known" | "mixed";
};

/**
 * Известные видео-модели Polza с ценой за секунду (29.11.2026). Только те, что тарифицируются
 * по секундам: у моделей с ценой за ролик ставка за секунду не считается, и в списке их нет.
 */
const KNOWN_VIDEO_MODELS: Array<{ id: string; name: string; pricePerSecond: number }> = [
  { id: "grok-imagine-video-1-5", name: "Grok Imagine Video 1.5", pricePerSecond: 1.62 },
  { id: "bytedance/seedance-2-mini", name: "Seedance 2 Mini", pricePerSecond: 2.56 },
  { id: "google/gemini-omni-1.2-flash", name: "Gemini Omni 1.2 Flash", pricePerSecond: 3 },
  { id: "kling/v3", name: "Kling 3.0", pricePerSecond: 10 },
  { id: "bytedance/seedance-2", name: "Seedance 2", pricePerSecond: 12.82 },
];

/** Ставка в кредитах за секунду, при которой ролик не идёт в убыток. */
export function recommendedCreditsPerSecond(pricePerSecond: number): number {
  return Math.max(1, Math.ceil(pricePerSecond / RUB_PER_CREDIT));
}

/** Рекомендованная ставка для известной модели; `null` — модель не из списка. */
export function creditsForKnownVideoModel(modelId: string): number | null {
  const id = modelId.trim().toLowerCase();
  const known = KNOWN_VIDEO_MODELS.find(item => item.id.toLowerCase() === id);
  return known ? recommendedCreditsPerSecond(known.pricePerSecond) : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function numberOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string") {
    const parsed = Number(value.replace(",", "."));
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

/** Все строки записи одним текстом: по ним видно, помечена ли модель как видео. */
function textOf(value: unknown, depth = 0): string {
  if (depth > 3) return "";
  if (typeof value === "string") return value.toLowerCase() + " ";
  if (Array.isArray(value)) return value.map(item => textOf(item, depth + 1)).join("");
  const record = asRecord(value);
  if (!record) return "";
  return Object.values(record).map(item => textOf(item, depth + 1)).join("");
}

/** Похоже ли на видео-модель: по типу/модальности, а если их нет — по идентификатору. */
export function looksLikeVideoModel(id: string, record: Record<string, unknown> | null): boolean {
  const markers = textOf([
    record?.type,
    record?.model_type,
    record?.modality,
    record?.modalities,
    record?.output,
    record?.output_modalities,
    record?.input_modalities,
    record?.categories,
    record?.tags,
    record?.architecture,
  ]);
  if (/\bvideo\b|\btext-to-video\b|\bimage-to-video\b/.test(markers)) return true;
  // Явная модальность без слова video означает, что модель точно не для роликов.
  if (/\b(chat|text|embedding|image|audio)\b/.test(markers) && !/video/.test(markers)) return false;
  const lower = id.toLowerCase();
  return /video|veo|kling|seedance|sora|runway|hailuo|pika|-i2v|img2video|text2video|-t2v/.test(lower);
}

/** Цена за секунду: каталоги называют её по-разному, поэтому проверяем известные ключи. */
export function pricePerSecondOf(record: Record<string, unknown>): number | null {
  const containers = [record, asRecord(record.pricing), asRecord(record.price), asRecord(record.metadata)];
  const keys = [
    "per_second",
    "perSecond",
    "price_per_second",
    "pricePerSecond",
    "second",
    "per_second_rub",
    "video_per_second",
  ];
  for (const container of containers) {
    if (!container) continue;
    for (const key of keys) {
      const value = numberOf(container[key]);
      if (value !== null) return value;
    }
  }
  // Вариант «массив тарифов»: {"price": [{"unit": "second", "amount": 2.56}]}.
  const list = Array.isArray(record.pricing) ? record.pricing : Array.isArray(record.price) ? record.price : [];
  for (const item of list) {
    const entry = asRecord(item);
    if (!entry) continue;
    if (/second|сек/i.test(stringOf(entry.unit) + " " + stringOf(entry.type))) {
      const value = numberOf(entry.amount) ?? numberOf(entry.value) ?? numberOf(entry.price);
      if (value !== null) return value;
    }
  }
  return null;
}

function itemsOf(payload: unknown): Array<Record<string, unknown>> {
  const root = asRecord(payload);
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(root?.data) ? root.data
      : Array.isArray(root?.models) ? root.models
        : [];
  return list.map(item => (typeof item === "string" ? { id: item } : asRecord(item))).filter(Boolean) as Array<Record<string, unknown>>;
}

function optionOf(id: string, name: string, pricePerSecond: number | null, source: VideoModelOption["source"]): VideoModelOption {
  return {
    id,
    name: name || id,
    pricePerSecond,
    recommendedCreditsPerSecond: pricePerSecond === null ? null : recommendedCreditsPerSecond(pricePerSecond),
    source,
  };
}

/** Разбор ответа каталога: только видео-модели, дешёвые сверху. */
export function parseVideoModelCatalog(payload: unknown): VideoModelOption[] {
  const options: VideoModelOption[] = [];
  const seen = new Set<string>();
  for (const record of itemsOf(payload)) {
    const id = stringOf(record.id) || stringOf(record.model) || stringOf(record.slug);
    if (!id || seen.has(id)) continue;
    if (!looksLikeVideoModel(id, record)) continue;
    seen.add(id);
    const name = stringOf(record.name) || stringOf(record.display_name) || stringOf(record.label);
    options.push(optionOf(id, name, pricePerSecondOf(record), "catalog"));
  }
  return options.sort(byPrice);
}

function byPrice(a: VideoModelOption, b: VideoModelOption): number {
  const left = a.pricePerSecond ?? Number.POSITIVE_INFINITY;
  const right = b.pricePerSecond ?? Number.POSITIVE_INFINITY;
  return left - right || a.id.localeCompare(b.id);
}

function knownOptions(): VideoModelOption[] {
  return KNOWN_VIDEO_MODELS.map(item =>
    optionOf(item.id, item.name, item.pricePerSecond, "known"),
  ).sort(byPrice);
}

function isPolza(baseUrl: string): boolean {
  try {
    return /(^|\.)polza\.ai$/i.test(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

/** Адрес каталога моделей. Polza просит тип явно, остальные отдают список как есть. */
export function videoModelsUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (/\/models$/i.test(base)) return base;
  return isPolza(base) ? base + "/models?type=video" : base + "/models";
}

/** Локальные и приватные адреса запрещены: админ не должен превратить сервер в SSRF-прокси. */
function blockedHost(host: string): boolean {
  return host === "localhost"
    || host.endsWith(".localhost")
    || host === "0.0.0.0"
    || host === "::1"
    || host === "metadata.google.internal"
    || /^127\./.test(host)
    || /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2[0-9]|3[01])\./.test(host);
}

export type VideoModelCatalogRequest = {
  baseUrl: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
};

/**
 * Список моделей для выбора. Сбой каталога не ошибка: возвращаются известные модели с
 * предупреждением, чтобы администратор мог продолжить настройку, а не смотреть на пустую форму.
 */
export async function fetchVideoModelCatalog(request: VideoModelCatalogRequest): Promise<VideoModelCatalog> {
  const baseUrl = request.baseUrl.trim();
  if (!baseUrl) {
    return { models: knownOptions(), warning: "Не задан Base URL — показаны только известные модели", source: "known" };
  }
  let url: URL;
  try {
    url = new URL(videoModelsUrl(baseUrl));
  } catch {
    return { models: knownOptions(), warning: "Base URL не является корректной ссылкой", source: "known" };
  }
  if (url.protocol !== "https:") {
    return { models: knownOptions(), warning: "Каталог моделей запрашивается только по https", source: "known" };
  }
  if (blockedHost(url.hostname.toLowerCase())) {
    return { models: knownOptions(), warning: "Локальные и приватные адреса запрещены", source: "known" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await (request.fetchImpl ?? fetch)(url.toString(), {
      method: "GET",
      headers: {
        accept: "application/json",
        ...(request.apiKey ? { authorization: "Bearer " + request.apiKey } : {}),
      },
      signal: controller.signal,
    });
    const text = (await response.text()).slice(0, MAX_RESPONSE_BYTES);
    if (!response.ok) {
      return { models: knownOptions(), warning: "Сервис ответил HTTP " + response.status + " — показаны известные модели", source: "known" };
    }
    let payload: unknown = null;
    try {
      payload = JSON.parse(text);
    } catch {
      return { models: knownOptions(), warning: "Каталог ответил не JSON — показаны известные модели", source: "known" };
    }
    const fromCatalog = parseVideoModelCatalog(payload);
    if (!fromCatalog.length) {
      return {
        models: knownOptions(),
        warning: "В каталоге не нашлось видео-моделей — показаны известные, ID можно вписать вручную",
        source: "known",
      };
    }
    // Дополняем каталог известными моделями, которых в нём не оказалось: цена из каталога главнее.
    const seen = new Set(fromCatalog.map(item => item.id.toLowerCase()));
    const extra = knownOptions().filter(item => !seen.has(item.id.toLowerCase()));
    const models = [...fromCatalog, ...extra].sort(byPrice);
    return { models, warning: null, source: extra.length ? "mixed" : "catalog" };
  } catch (error) {
    const message = error instanceof Error && error.name === "AbortError"
      ? "Каталог не ответил за 10 секунд"
      : "Не удалось получить каталог моделей";
    return { models: knownOptions(), warning: message + " — показаны известные модели", source: "known" };
  } finally {
    clearTimeout(timer);
  }
}
