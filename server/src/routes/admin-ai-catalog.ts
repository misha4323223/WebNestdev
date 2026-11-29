import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { getPlatformProviderConfig } from "../provider/platform-provider.js";
import { defaultUpstreamRouting } from "../provider/upstream-routing.js";
import {
  estimatedUpstreamCost,
  getUpstreamCatalogIndex,
  type UpstreamCatalogIndex,
  type UpstreamCatalogModel,
  type UpstreamCatalogProvider,
} from "../provider/upstream-catalog.js";

/**
 * Каталог моделей шлюза для внешней админки.
 *
 * Вкладке «AI-провайдер» нужен список моделей одним ответом: id, контекст, число провайдеров,
 * поддержка инструментов и ориентир по цене. Отдельный маршрут, а не расширение
 * `/api/admin/ai/providers`: там каталог одной модели, здесь — весь список, и кэш у них разный.
 *
 * Ключ черновика передаётся только заголовком `x-ai-provider-key`: в query он попал бы в журнал
 * запросов. Если Base URL совпадает с сохранённым, хватает сохранённого ключа.
 */
const baseUrl = z.string().trim().url().max(500).refine(value => /^https?:\/\//i.test(value), "Нужен адрес вида https://…");
const querySchema = z.object({
  baseUrl: baseUrl.optional(),
  refresh: z.union([z.string(), z.boolean()]).optional(),
});

export type CatalogPrice = {
  /** Цена за 1M входных токенов в валюте каталога; `null` — цена не разобрана. */
  prompt: number | null;
  /** Цена за 1M выходных токенов. */
  completion: number | null;
  currency: string | null;
};

export type CatalogModelSummary = {
  id: string;
  name: string;
  contextLength: number | null;
  topProvider: string | null;
  providerCount: number;
  /** Хотя бы один провайдер модели умеет вызов инструментов — агенту это обязательно. */
  tools: boolean;
  /** Самая дешёвая точка входа под профиль нагрузки по умолчанию. */
  price: CatalogPrice | null;
  /** Цена провайдера, который шлюз считает основным (`top_provider`). */
  topPrice: CatalogPrice | null;
};

export type AdminAiCatalogRouteDeps = {
  /** В тестах подменяется, чтобы не ходить в сеть. */
  index: typeof getUpstreamCatalogIndex;
  saved: typeof getPlatformProviderConfig;
};

function refreshRequested(value: string | boolean | undefined) {
  return value === true || value === "1" || value === "true" || value === "yes";
}

function normalizeBaseUrl(value: string) {
  return value.trim().replace(/\/+$/, "");
}

function priceOf(provider: UpstreamCatalogProvider): CatalogPrice {
  return {
    prompt: provider.promptPerMillion,
    completion: provider.completionPerMillion,
    currency: provider.currency.trim() || null,
  };
}

/**
 * Самая дешёвая точка входа. Сравниваем не «цену входа», а оценку под профиль нагрузки:
 * у одной модели вход дешевле, у другой выход, и выбор только по входу ошибается.
 */
export function cheapestCatalogPrice(providers: UpstreamCatalogProvider[]): CatalogPrice | null {
  const assumed = defaultUpstreamRouting().assumedInputPerOutput;
  let best: UpstreamCatalogProvider | null = null;
  let bestCost = Infinity;
  for (const provider of providers) {
    const cost = estimatedUpstreamCost(provider, assumed);
    if (cost === null || cost >= bestCost) continue;
    best = provider;
    bestCost = cost;
  }
  return best ? priceOf(best) : null;
}

export function summarizeCatalogModel(model: Omit<UpstreamCatalogModel, "stale">): CatalogModelSummary {
  const top = model.topProvider
    ? model.providers.find(provider => provider.name === model.topProvider) ?? null
    : null;
  return {
    id: model.id,
    name: model.name,
    contextLength: model.contextLength,
    topProvider: model.topProvider,
    providerCount: model.providers.length,
    tools: model.providers.some(provider => provider.tools),
    price: cheapestCatalogPrice(model.providers),
    topPrice: top ? priceOf(top) : null,
  };
}

/** Валюта ответа: первая разобранная цена каталога; `null` — цен нет вообще. */
function catalogCurrency(index: UpstreamCatalogIndex): string | null {
  for (const model of index.models.values()) {
    for (const provider of model.providers) {
      if (provider.currency.trim()) return provider.currency.trim().toUpperCase();
    }
  }
  return null;
}

export async function registerAdminAiCatalogRoutes(
  app: FastifyInstance,
  overrides: Partial<AdminAiCatalogRouteDeps> = {},
) {
  const deps: AdminAiCatalogRouteDeps = {
    index: getUpstreamCatalogIndex,
    saved: getPlatformProviderConfig,
    ...overrides,
  };

  app.get("/api/admin/ai/catalog", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const parsed = querySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте Base URL" });
    }

    const saved = deps.saved();
    const targetBaseUrl = parsed.data.baseUrl ?? saved?.baseUrl;
    if (!targetBaseUrl) return reply.code(400).send({ error: "Укажите Base URL" });

    // Ключ в query не принимаем: URL с query попадает в журнал запросов.
    const headerKey = request.headers["x-ai-provider-key"];
    const draftToken = (Array.isArray(headerKey) ? headerKey[0] : headerKey)?.trim();
    const sameBase = Boolean(saved && normalizeBaseUrl(saved.baseUrl) === normalizeBaseUrl(targetBaseUrl));
    const token = draftToken || (sameBase ? saved?.token : undefined);

    const index = await deps.index(targetBaseUrl, token, {
      refresh: refreshRequested(parsed.data.refresh),
    });
    if (!index) {
      return reply.code(502).send({
        error: "Каталог моделей недоступен: проверьте Base URL, ключ и доступность шлюза",
        baseUrl: targetBaseUrl,
      });
    }

    const models = [...index.models.values()].map(summarizeCatalogModel);
    return {
      baseUrl: targetBaseUrl,
      fetchedAt: index.fetchedAt,
      stale: index.stale,
      currency: catalogCurrency(index),
      count: models.length,
      models,
    };
  });
}
