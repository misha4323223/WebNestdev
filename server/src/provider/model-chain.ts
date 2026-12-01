/**
 * Резервная цепочка моделей платформы.
 *
 * Админка хранит порядок моделей в `PLATFORM_AI_MODEL_CHAIN` (JSON-массив id, максимум 8).
 * Запуск начинается с выбранной модели, а если она отказала до первого байта ответа, шаг
 * переходит к следующей по списку. Пустой массив выключает обход: работает только выбранная
 * модель, как и до появления цепочки.
 *
 * Правила те же, что у `FailoverProvider` бесплатной модели, и по тем же причинам:
 *
 * - переключение только до первого байта — часть ответа уже показана пользователю;
 * - отказ по контексту и по числу сообщений не переключает: это лечится сокращением истории,
 *   а смена модели только сожгла бы её паузу на том же отказе;
 * - отказ одной модели ставит её в паузу на процесс, чтобы следующий шаг не начинался с неё.
 */
import { getPlatformEnv } from "../platform/platform-env.js";
import { listPlatformModels, platformModelProviderConfig, type PlatformModelPlan } from "../platform/platform-models.js";
import { getPlatformProviderConfig, type PlatformProviderConfig } from "./platform-provider.js";
import { createProvider } from "./index.js";
import { ProviderHttpError } from "./provider-errors.js";
import { refusalLabel,refusalShape } from "./provider-refusals.js";
import { recordProviderFailover } from "./provider-telemetry.js";
import { providerRetryDecision } from "./provider-retry.js";
import type { Provider, ProviderChunk, ProviderStreamOptions } from "./provider-types.js";

/** Имя переменной в хранилище платформы: её же читает админка. */
export const MODEL_CHAIN_ENV = "PLATFORM_AI_MODEL_CHAIN";
/** Верхняя граница: длиннее цепочка не даёт надёжности, только задержку на отказ. */
export const MODEL_CHAIN_MAX = 8;

export type ModelChainEntry = {
  /** id модели в каталоге платформы: `nestdev` — основная, остальные — из `/api/admin/ai/models`. */
  id: string;
  /** Человеческое имя для лога и админки. */
  name: string;
  config: PlatformProviderConfig;
  /** Основная модель живёт в `PLATFORM_AI_*`, а не в каталоге `platform/models.json`. */
  builtin: boolean;
  enabled: boolean;
  /** Тарифы, на которых модель разрешена: резерв не должен поднять модель выше тарифа. */
  plans: PlatformModelPlan[];
};

export type ModelChainRead = {
  ids: string[];
  problem: string | null;
};

/**
 * Разбор сохранённого значения. Ошибка не роняет запуск: `problem` читает админка, а рантайм
 * работает без цепочки — как будто она пустая.
 */
export function parseModelChain(raw: string | null | undefined): ModelChainRead {
  const text = (raw ?? "").trim();
  if (!text) return { ids: [], problem: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ids: [], problem: "PLATFORM_AI_MODEL_CHAIN: нужен JSON-массив id моделей" };
  }
  if (!Array.isArray(parsed)) {
    return { ids: [], problem: "PLATFORM_AI_MODEL_CHAIN: нужен JSON-массив id моделей" };
  }
  if (parsed.length > MODEL_CHAIN_MAX) {
    return { ids: [], problem: "PLATFORM_AI_MODEL_CHAIN: не больше " + MODEL_CHAIN_MAX + " моделей" };
  }
  const ids: string[] = [];
  for (const item of parsed) {
    const id = typeof item === "string" ? item.trim() : "";
    if (!id) return { ids: [], problem: "PLATFORM_AI_MODEL_CHAIN: id модели должен быть непустой строкой" };
    if (ids.includes(id)) continue;
    ids.push(id);
  }
  return { ids, problem: null };
}

/** Действующая цепочка: значение панели важнее переменной окружения. */
export function readModelChain(): ModelChainRead {
  return parseModelChain(getPlatformEnv(MODEL_CHAIN_ENV));
}

/**
 * Что можно поставить в цепочку: основная модель и все сохранённые модели платформы.
 * Выключенные модели отдаются с `enabled: false` — админке нужно показать причину, почему id
 * не принимается.
 */
export async function listModelChainCandidates(): Promise<ModelChainEntry[]> {
  const entries: ModelChainEntry[] = [];
  const main = getPlatformProviderConfig();
  if (main) {
    entries.push({
      id: "nestdev",
      name: "NestDev",
      config: main,
      builtin: true,
      enabled: true,
      plans: ["pro", "team"],
    });
  }
  for (const model of await listPlatformModels()) {
    entries.push({
      id: model.id,
      name: model.name,
      config: platformModelProviderConfig(model),
      builtin: false,
      enabled: model.enabled,
      plans: model.plans,
    });
  }
  return entries;
}

export async function resolveModelChainEntry(
  id: string,
  plan?: PlatformModelPlan,
): Promise<ModelChainEntry | null> {
  const candidates = await listModelChainCandidates();
  return candidates.find(entry => entry.id === id && entry.enabled && (!plan || entry.plans.includes(plan))) ?? null;
}

type FailureKind = "auth" | "rate" | "unavailable" | "bad-request";

const AUTH_COOLDOWN_MS = 10 * 60_000;
const RATE_COOLDOWN_MS = 60_000;
const UNAVAILABLE_COOLDOWN_MS = 30_000;
const BAD_REQUEST_COOLDOWN_MS = 5 * 60_000;
/** Отказ формы лечится правкой запроса, а не сменой модели: пауза короткая, причина — в лог. */
const SHAPE_COOLDOWN_MS = 60_000;
const MIN_RATE_COOLDOWN_MS = 5_000;

/**
 * Причина, по которой модель выбывает из цепочки. Как и у бесплатной модели, отказ по контексту
 * и по числу сообщений сюда не входит: такой запрос лечится сокращением истории, а не сменой
 * модели. `bad-request` переключает: одна модель может не поддерживать инструменты, а другая —
 * поддерживать; ради этого резерв и нужен.
 */
function failureKind(error: unknown): FailureKind | null {
  if (error instanceof ProviderHttpError) {
    if (error.code === "AUTH") return "auth";
    if (error.code === "RATE_LIMIT") return "rate";
    if (error.code === "UNAVAILABLE") return "unavailable";
    if (error.code === "BAD_REQUEST") return "bad-request";
    return null;
  }
  if (providerRetryDecision(error).retryable) return "unavailable";
  return null;
}

function cooldownFor(kind: FailureKind, error: unknown) {
  if (kind === "auth") return AUTH_COOLDOWN_MS;
  if (kind === "bad-request" && error instanceof ProviderHttpError && refusalShape(error.detail) !== "unknown") {
    return SHAPE_COOLDOWN_MS;
  }
  if (kind === "bad-request") return BAD_REQUEST_COOLDOWN_MS;
  if (kind === "unavailable") return UNAVAILABLE_COOLDOWN_MS;
  const asked = error instanceof ProviderHttpError ? error.retryAfterMs : undefined;
  return Math.max(MIN_RATE_COOLDOWN_MS, asked && asked > 0 ? asked : RATE_COOLDOWN_MS);
}

function failureLabel(kind: FailureKind, error?: unknown) {
  if (kind === "bad-request") {
    const shape = error instanceof ProviderHttpError ? refusalShape(error.detail) : "unknown";
    return shape === "unknown" ? "запрос отклонён" : "форма запроса отклонена: " + refusalLabel(shape);
  }
  return kind === "auth" ? "ключ отклонён"
    : kind === "rate" ? "лимит частоты"
      : "модель недоступна";
}

export type ModelChainProviderOptions = {
  /** Часы — для тестов, чтобы не ждать настоящие минуты. */
  now?: () => number;
  /** Как создать провайдера для записи цепочки; по умолчанию OpenAI-совместимый. */
  create?: (entry: ModelChainEntry) => Provider;
  /** Куда писать переключения; по умолчанию в лог сервера. */
  log?: (message: string) => void;
};

/** Модель с резервом: обход по порядку, пауза на отказавшую модель, память на процесс. */
export class ModelChainProvider implements Provider {
  private readonly cooldowns = new Map<string, number>();
  private readonly now: () => number;
  private readonly create: (entry: ModelChainEntry) => Provider;
  private readonly log: (message: string) => void;

  constructor(private readonly entries: ModelChainEntry[], options: ModelChainProviderOptions = {}) {
    this.now = options.now ?? Date.now;
    this.create = options.create ?? (entry => createProvider(entry.config));
    this.log = options.log ?? (message => console.warn(message));
  }

  private isCooling(entry: ModelChainEntry) {
    return (this.cooldowns.get(entry.id) ?? 0) > this.now();
  }

  private nextRecoveryMs() {
    const now = this.now();
    const times = this.entries
      .map(entry => this.cooldowns.get(entry.id) ?? 0)
      .filter(until => until > now);
    return times.length ? Math.min(...times) - now : 0;
  }

  async *stream(
    messages: Parameters<Provider["stream"]>[0],
    _model: string,
    tools?: unknown[],
    signal?: AbortSignal,
    options?: ProviderStreamOptions,
  ): AsyncGenerator<ProviderChunk> {
    if (!this.entries.length) throw new Error("Не настроена ни одна модель цепочки");
    if (signal?.aborted) throw new Error("Запуск агента отменён");

    const order = this.entries.filter(entry => !this.isCooling(entry));
    if (!order.length) {
      // Все модели в паузе: отдаём 429 с реальным сроком, чтобы повтор шага подождал,
      // а не долбил остывающие модели на каждом шаге.
      throw new ProviderHttpError(
        429,
        "Все модели цепочки временно недоступны",
        Math.max(1_000, this.nextRecoveryMs()),
      );
    }

    let lastError: unknown = null;
    for (const entry of order) {
      if (signal?.aborted) throw new Error("Запуск агента отменён");
      let emitted = false;
      const startedAt = this.now();
      try {
        const provider = this.create(entry);
        for await (const chunk of provider.stream(messages, entry.config.model, tools, signal, options)) {
          if (!emitted) {
            // Строка на первый байт: по логу видно, какая модель ответила на самом деле.
            this.log("[chain] " + entry.name + " ответил за " + Math.max(0, this.now() - startedAt) + " мс");
          }
          emitted = true;
          yield chunk;
        }
        this.cooldowns.delete(entry.id);
        return;
      } catch (error) {
        // Ответ уже ушёл пользователю: вторая модель прислала бы его заново.
        if (emitted) throw error;
        if (signal?.aborted) throw error;
        const kind = failureKind(error);
        if (!kind) throw error;
        lastError = error;
        const wait = cooldownFor(kind, error);
        this.cooldowns.set(entry.id, this.now() + wait);
        recordProviderFailover(entry.name);
        this.log("[chain] " + entry.name + ": " + failureLabel(kind, error) + ", пауза " + Math.round(wait / 1000) + " с");
        if (kind === "bad-request" && error instanceof ProviderHttpError) {
          this.log("[chain] " + entry.name + ": причина — " + (error.upstreamDetail ?? error.detail));
        }
      }
    }

    throw lastError ?? new ProviderHttpError(
      429,
      "Все модели цепочки временно недоступны",
      Math.max(1_000, this.nextRecoveryMs()),
    );
  }
}

/**
 * Провайдер запуска с учётом цепочки.
 *
 * `id`/`config` — модель, выбранная для этого запуска (основная платформа или модель каталога
 * под тариф пользователя). Цепочка только добавляет резерв и не подменяет выбранную модель.
 *
 * `plan` сужает резерв тарифом: без него цепочка могла бы увести пользователя «Плюса» на
 * модель, которую администратор включил только для «Премиума», и списать лишнее. Если тариф не
 * передан (служебный запуск), участвуют все включённые модели.
 */
export async function createModelChainProvider(options: {
  id: string;
  config: PlatformProviderConfig | null;
  plan?: PlatformModelPlan;
  /** Для тестов: готовый порядок вместо сохранённого. */
  chain?: string[];
}): Promise<Provider> {
  const chain = options.chain ?? readModelChain().ids;
  const entries: ModelChainEntry[] = [];
  const seen = new Set<string>();
  const push = (entry: ModelChainEntry | null) => {
    if (!entry || !entry.enabled) return;
    if (options.plan && !entry.plans.includes(options.plan)) return;
    const key = entry.config.baseUrl.trim().replace(/\/+$/, "") + "|" + entry.config.model;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(entry);
  };

  const primary: ModelChainEntry | null = options.config
    ? {
        id: options.id,
        name: options.id === "nestdev" ? "NestDev" : options.id,
        config: options.config,
        builtin: options.id === "nestdev",
        enabled: true,
        plans: ["pro", "team"],
      }
    : await resolveModelChainEntry(options.id, options.plan);
  push(primary);
  for (const id of chain) {
    if (id === options.id) continue;
    push(await resolveModelChainEntry(id, options.plan));
  }

  if (!entries.length) return createProvider(options.config ?? undefined);
  if (entries.length === 1) {
    const only = entries[0];
    if (only) return createProvider(only.config);
  }
  return new ModelChainProvider(entries);
}
