import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { recordAudit } from "../security/audit-journal.js";
import { savePlatformEnv } from "../platform/platform-env.js";
import { platformAiProviderStatus } from "../platform/ai-provider.js";
import { mainCreditRates, creditRatesProblem, normalizeCreditRates } from "../account/credits.js";
import { getPlatformProviderConfig } from "../provider/platform-provider.js";
import { testProviderConnection } from "../provider/connection-test.js";
import {
  defaultUpstreamRouting,
  normalizeUpstreamRouting,
  stringifyUpstreamRouting,
  upstreamRoutingProblem,
  type UpstreamRouting,
} from "../provider/upstream-routing.js";
import {
  estimatedUpstreamCost,
  getUpstreamModelCatalog,
  rankUpstreamProviders,
  resolveUpstreamProviderName,
  upstreamProviderEligible,
} from "../provider/upstream-catalog.js";
import { getPlatformModel } from "../platform/platform-models.js";
import { describeImage, getDedicatedVisionConfig, visionStatus, type VisionConfig } from "../provider/vision.js";
import { upstreamRoutingSchema } from "./admin-ai-schema.js";
import { registerAdminAiCatalogRoutes } from "./admin-ai-catalog.js";
import { registerAdminAiChainRoutes } from "./admin-ai-chain.js";
import { registerAdminAiFreeRoutes } from "./admin-ai-free.js";

const baseUrl = z.string().trim().url().max(500).refine(value => /^https?:\/\//i.test(value), "Нужен адрес вида https://…");
/** Частичные ставки: админ-приложение может прислать только изменённое поле. */
const creditRatesSchema = z.object({
  inputPerMillion: z.number().finite().min(0).max(1_000_000).optional(),
  outputPerMillion: z.number().finite().min(0).max(1_000_000).optional(),
  minimumPerRun: z.number().int().min(0).max(10_000).optional(),
}).partial().nullable().optional();
const providerSchema = z.object({
  provider: z.string().trim().min(1, "Укажите название провайдера").max(120),
  baseUrl,
  model: z.string().trim().min(1, "Укажите модель").max(300),
  /** Пусто — сохранить текущий ключ: так смена модели не требует повторной вставки секрета. */
  apiKey: z.string().trim().max(20_000).optional(),
  /** Ставки списания кредитов основной модели; не рубли провайдера. */
  creditRates: creditRatesSchema,
  /** `null` возвращает авто-выбор шлюза; отсутствие поля оставляет настройку как была. */
  routing: upstreamRoutingSchema,
});
const testSchema = z.object({
  provider: z.string().trim().max(120).optional(),
  baseUrl,
  model: z.string().trim().min(1, "Укажите модель").max(300),
  apiKey: z.string().trim().max(20_000).optional(),
  /** Проверить черновик с той же цепочкой провайдеров; без поля берётся сохранённая. */
  routing: upstreamRoutingSchema,
});
const catalogQuerySchema = z.object({
  /** id модели каталога: возьмём её Base URL, модель и сохранённый ключ. */
  id: z.string().trim().min(2).max(32).optional(),
  baseUrl: baseUrl.optional(),
  model: z.string().trim().min(1).max(300).optional(),
  refresh: z.union([z.string(), z.boolean()]).optional(),
});

/**
 * Модель зрения из админки.
 *
 * По умолчанию картинку из чата видит сама главная модель — сюда заходят только тогда, когда
 * она не умеет изображения: тогда описание делает эта модель, а текст описания попадает в
 * сообщение. Пустое поле стирает значение: пустая модель возвращает поведение по умолчанию.
 */
const visionSchema = z.object({
  /** `auto` — главная модель пробует сама; `off` — изображения в неё не отправляются вообще. */
  mode: z.enum(["auto", "off"]).optional(),
  model: z.string().trim().max(300).optional(),
  baseUrl: baseUrl.optional(),
  provider: z.string().trim().max(120).optional(),
  /** Пусто — сохранить текущий ключ: смена модели не должна требовать повторной вставки секрета. */
  apiKey: z.string().trim().max(20_000).optional(),
});
const visionTestSchema = z.object({
  model: z.string().trim().min(1, "Укажите модель зрения").max(300),
  baseUrl: baseUrl.optional(),
  provider: z.string().trim().max(120).optional(),
  apiKey: z.string().trim().max(20_000).optional(),
});
/** Крошечный PNG для проверки связи: модель должна ответить текстом, а не понять картинку. */
const PROBE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

export type AdminAiRouteDeps = {
  save: typeof savePlatformEnv;
  testAi: typeof testProviderConnection;
  /** Каталог провайдеров; в тестах подменяется, чтобы не ходить в сеть. */
  catalog: typeof getUpstreamModelCatalog;
  /** Проверка модели зрения; в тестах подменяется, чтобы не ходить в сеть. */
  probeVision: (config: VisionConfig, bytes: Buffer) => Promise<string>;
};

function normalizeBaseUrl(value: string) {
  return value.trim().replace(/\/+$/, "");
}

function refreshRequested(value: string | boolean | undefined) {
  return value === true || value === "1" || value === "true" || value === "yes";
}

/**
 * Главный провайдер платформы для отдельного приложения админки: тот же Bearer-вход, что и
 * у остальных `/api/admin/*`. Ответы не содержат ключ даже замаскированным; проверка черновика
 * идёт с новым ключом или с уже сохранённым, если новый не передан.
 */
export async function registerAdminAiRoutes(app: FastifyInstance, overrides: Partial<AdminAiRouteDeps> = {}) {
  const deps: AdminAiRouteDeps = {
    save: savePlatformEnv,
    testAi: testProviderConnection,
    catalog: getUpstreamModelCatalog,
    probeVision: (config, bytes) => describeImage(config, { bytes, contentType: "image/png" }),
    ...overrides,
  };

  app.get("/api/admin/ai", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    // Модель зрения рядом с главной: админке не нужен второй запрос, чтобы показать оба поля.
    return { ai: platformAiProviderStatus(), vision: visionStatus() };
  });

  app.post("/api/admin/ai", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const parsed = providerSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте провайдера, адрес и модель" });
    const values: Record<string, string> = {
      PLATFORM_AI_PROVIDER: parsed.data.provider,
      PLATFORM_AI_BASE_URL: parsed.data.baseUrl,
      PLATFORM_AI_MODEL: parsed.data.model,
    };
    if (parsed.data.apiKey?.trim()) values.PLATFORM_AI_API_KEY = parsed.data.apiKey;

    let routingForAudit: unknown = undefined;
    if (parsed.data.routing === null) {
      // Пустая строка удаляет значение панели: остаётся поведение по умолчанию (`auto`).
      values.PLATFORM_AI_ROUTING = "";
      routingForAudit = null;
    } else if (parsed.data.routing !== undefined) {
      const routing = normalizeUpstreamRouting(parsed.data.routing);
      const problem = routing ? upstreamRoutingProblem(routing) : "проверьте режим, список провайдеров и maxPrice";
      if (!routing || problem) return reply.code(400).send({ error: "routing: " + problem });
      values.PLATFORM_AI_ROUTING = stringifyUpstreamRouting(routing);
      routingForAudit = routing;
    }

    if (parsed.data.creditRates === null) {
      // Пустая строка удаляет значение панели: ставки возвращаются к окружению, затем к базовым.
      values.PLATFORM_AI_CREDITS_INPUT_PER_MILLION = "";
      values.PLATFORM_AI_CREDITS_OUTPUT_PER_MILLION = "";
      values.PLATFORM_AI_CREDITS_MINIMUM_PER_RUN = "";
    } else if (parsed.data.creditRates !== undefined) {
      const next = normalizeCreditRates(parsed.data.creditRates, mainCreditRates());
      const problem = creditRatesProblem(next);
      if (problem) return reply.code(400).send({ error: problem });
      // Сохраняем только присланные поля: остальные продолжают читаться из окружения, пока
      // админ-приложение не переопределит их явно.
      if (parsed.data.creditRates.inputPerMillion !== undefined) {
        values.PLATFORM_AI_CREDITS_INPUT_PER_MILLION = String(next.inputPerMillion);
      }
      if (parsed.data.creditRates.outputPerMillion !== undefined) {
        values.PLATFORM_AI_CREDITS_OUTPUT_PER_MILLION = String(next.outputPerMillion);
      }
      if (parsed.data.creditRates.minimumPerRun !== undefined) {
        values.PLATFORM_AI_CREDITS_MINIMUM_PER_RUN = String(next.minimumPerRun);
      }
    }
    const result = await deps.save(values);
    if (result.skipped.length) {
      return reply.code(400).send({ error: result.skipped.map(item => item.name + " — " + item.message).join("; ") });
    }
    await recordAudit({
      action: "platform.keys.updated",
      actorType: "admin",
      actorId: auth.admin.id,
      actorLabel: auth.admin.email,
      ip: request.ip,
      details: {
        saved: result.saved.join(", "),
        cleared: result.cleared.join(", "),
        provider: parsed.data.provider,
        model: parsed.data.model,
        ...(routingForAudit !== undefined ? { routing: routingForAudit } : {}),
      },
    });
    return { saved: true, ai: platformAiProviderStatus() };
  });

  app.post("/api/admin/ai/test", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const parsed = testSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте адрес и модель" });
    const saved = getPlatformProviderConfig();
    let routing: UpstreamRouting | undefined;
    if (parsed.data.routing === null) {
      routing = undefined;
    } else if (parsed.data.routing !== undefined) {
      const normalized = normalizeUpstreamRouting(parsed.data.routing);
      const problem = normalized ? upstreamRoutingProblem(normalized) : "проверьте режим, список провайдеров и maxPrice";
      if (!normalized || problem) return reply.code(400).send({ error: "routing: " + problem });
      routing = normalized;
    } else if (saved && normalizeBaseUrl(saved.baseUrl) === normalizeBaseUrl(parsed.data.baseUrl) && saved.model === parsed.data.model) {
      // Проверка того же адреса и модели должна проверять и выбранную цепочку.
      routing = saved.routing;
    }
    return deps.testAi({
      provider: parsed.data.provider?.trim() || saved?.provider || "Платформа NestDev",
      baseUrl: parsed.data.baseUrl,
      model: parsed.data.model,
      token: parsed.data.apiKey?.trim() || saved?.token,
      ...(routing ? { routing } : {}),
    });
  });

  /**
   * Модель зрения: что сейчас настроено. Ключ не возвращается даже замаскированным — только факт
   * его наличия: по этому ответу админка показывает «настроено/нет» без секрета в браузере.
   */
  app.get("/api/admin/ai/vision", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    return { vision: visionStatus() };
  });

  app.post("/api/admin/ai/vision", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const parsed = visionSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте модель зрения и адрес" });
    const values: Record<string, string> = {};
    if (parsed.data.mode !== undefined) values.PLATFORM_VISION_MODE = parsed.data.mode === "off" ? "off" : "";
    if (parsed.data.model !== undefined) values.PLATFORM_VISION_MODEL = parsed.data.model;
    if (parsed.data.baseUrl !== undefined) values.PLATFORM_VISION_BASE_URL = parsed.data.baseUrl;
    if (parsed.data.provider !== undefined) values.PLATFORM_VISION_PROVIDER = parsed.data.provider;
    if (parsed.data.apiKey?.trim()) values.PLATFORM_VISION_API_KEY = parsed.data.apiKey;
    if (!Object.keys(values).length) return reply.code(400).send({ error: "Нечего сохранять: передайте модель, адрес, ключ или режим" });
    const result = await deps.save(values);
    if (result.skipped.length) {
      return reply.code(400).send({ error: result.skipped.map(item => item.name + " — " + item.message).join("; ") });
    }
    await recordAudit({
      action: "platform.vision.updated",
      actorType: "admin",
      actorId: auth.admin.id,
      actorLabel: auth.admin.email,
      ip: request.ip,
      details: {
        saved: result.saved.join(", "),
        cleared: result.cleared.join(", "),
        model: parsed.data.model ?? null,
        mode: parsed.data.mode ?? null,
      },
    });
    return { saved: true, vision: visionStatus() };
  });

  /**
   * Проверка модели зрения до сохранения: черновик (адрес, модель, ключ) или то, что уже
   * сохранено, если нового ключа нет. Ответ `ok:false` — это вердикт провайдера, а не сбой админки:
   * именно так видно, что ключ или модель вставлены неверно.
   */
  app.post("/api/admin/ai/vision/test", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const parsed = visionTestSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте адрес и модель" });
    const saved = getDedicatedVisionConfig();
    const config: VisionConfig = {
      provider: parsed.data.provider?.trim() || saved?.provider || "vision",
      baseUrl: parsed.data.baseUrl ?? saved?.baseUrl ?? "",
      model: parsed.data.model,
      key: parsed.data.apiKey?.trim() || saved?.key || "",
    };
    if (!config.baseUrl) return reply.code(400).send({ error: "Укажите Base URL модели зрения или сохраните PLATFORM_AI_BASE_URL" });
    const started = Date.now();
    try {
      const answer = (await deps.probeVision(config, PROBE_PNG)).trim();
      if (!answer) return { ok: false, error: "Модель ответила пустым текстом — скорее всего, она не принимает изображения", model: config.model, provider: config.provider, latencyMs: Date.now() - started };
      return { ok: true, model: config.model, provider: config.provider, latencyMs: Date.now() - started, preview: answer.slice(0, 200) };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        model: config.model,
        provider: config.provider,
        latencyMs: Date.now() - started,
      };
    }
  });

  /**
   * Каталог провайдеров выбранной модели: кто есть, сколько стоит, умеет ли инструменты и кого
   * выберет `cheapest`. Это единственный источник для выбора в внешней админке: список не
   * зашит в приложение и обновляется из Polza без выкатки.
   */
  app.get("/api/admin/ai/providers", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const parsed = catalogQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте модель и адрес" });

    const saved = getPlatformProviderConfig();
    const catalogModel = parsed.data.id ? await getPlatformModel(parsed.data.id) : null;
    if (parsed.data.id && !catalogModel) return reply.code(404).send({ error: "Модель не найдена" });

    const targetBaseUrl = parsed.data.id
      ? catalogModel?.baseUrl
      : parsed.data.baseUrl ?? saved?.baseUrl;
    const targetModel = parsed.data.id
      ? catalogModel?.model
      : parsed.data.model ?? saved?.model;
    if (!targetBaseUrl || !targetModel) {
      return reply.code(400).send({ error: "Укажите baseUrl и model или id модели каталога" });
    }

    const sameBase = Boolean(saved && normalizeBaseUrl(saved.baseUrl) === normalizeBaseUrl(targetBaseUrl));
    // Черновик новой модели ещё не сохранён, поэтому его ключ неоткуда взять, кроме заголовка.
    // Ключ в query не принимаем: Fastify пишет URL с query в лог, и секрет попал бы в журнал.
    const headerKey = request.headers["x-ai-provider-key"];
    const draftToken = (Array.isArray(headerKey) ? headerKey[0] : headerKey)?.trim();
    const token = catalogModel?.apiKey ?? draftToken ?? (sameBase ? saved?.token : undefined);
    const catalog = await deps.catalog(targetBaseUrl, token, targetModel, { refresh: refreshRequested(parsed.data.refresh) });
    if (!catalog) {
      return reply.code(502).send({
        error: "Каталог провайдеров недоступен: проверьте Base URL, ключ и доступность шлюза",
        baseUrl: targetBaseUrl,
        model: targetModel,
      });
    }

    // Routing главной модели относится только к ней. Для черновика Mini с другим адресом или
    // моделью он не должен показывать чужой выбранный список — начинаем с auto.
    const savedRouting = saved && sameBase && saved.model === targetModel ? saved.routing : undefined;
    const routing = catalogModel?.routing ?? savedRouting ?? defaultUpstreamRouting();
    const ranked = rankUpstreamProviders(catalog.providers, routing);
    const rankedNames = new Set(ranked.map(provider => provider.name));
    const selected = new Set(
      routing.mode === "fixed"
        ? routing.providers.map(name => resolveUpstreamProviderName(catalog.providers, name) ?? name)
        : routing.mode === "cheapest" ? [...rankedNames]
          : [],
    );

    return {
      baseUrl: targetBaseUrl,
      model: targetModel,
      fetchedAt: catalog.fetchedAt,
      stale: catalog.stale,
      topProvider: catalog.topProvider,
      routing,
      recommended: ranked[0]?.name ?? null,
      providers: catalog.providers.map(provider => ({
        ...provider,
        estimatedCost: estimatedUpstreamCost(provider, routing.assumedInputPerOutput),
        eligible: upstreamProviderEligible(provider, routing),
        selected: selected.has(provider.name),
      })),
    };
  });

  // Каталог моделей одним ответом и резервная цепочка: вкладка «AI-провайдер» внешней админки
  // читает их отдельно от каталога провайдеров одной модели выше.
  await registerAdminAiCatalogRoutes(app);
  await registerAdminAiChainRoutes(app);
  // Бесплатная модель тарифа «Старт»: отдельный экран админки, отдельные переменные.
  await registerAdminAiFreeRoutes(app);
}
