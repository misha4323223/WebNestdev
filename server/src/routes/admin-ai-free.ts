import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { recordAudit } from "../security/audit-journal.js";
import { savePlatformEnv } from "../platform/platform-env.js";
import { freeModelStatus, getFreeModelConfig } from "../provider/free-model.js";
import { testProviderConnection } from "../provider/connection-test.js";

/**
 * Бесплатная модель тарифа «Старт» для внешней админки.
 *
 * Тот же Bearer-вход, что у остальных `/api/admin/*`. Ключи не возвращаются даже замаскированными:
 * администратору нужно видеть, задан ли ключ, сколько их и откуда они взяты. Пустой `apiKey`
 * оставляет сохранённый ключ, `clearKeys` удаляет все три и возвращает чтение из окружения.
 * Пустой адрес или модель тоже возвращают значение из окружения — так настройку можно снять.
 */
const KEY_NAMES = ["PLATFORM_AI_FREE_KEY_1", "PLATFORM_AI_FREE_KEY_2", "PLATFORM_AI_FREE_KEY_3"] as const;

const freeUrl = z.string().trim().max(500).refine(
  value => !value || /^https?:\/\/[^\s]+$/i.test(value),
  "Нужен адрес вида https://…",
);

const freeSchema = z.object({
  baseUrl: freeUrl.optional(),
  model: z.string().trim().max(300).optional(),
  provider: z.string().trim().max(120).optional(),
  /** Один ключ: заменяет первый. Остальные ключи остаются как были. */
  apiKey: z.string().trim().max(20_000).optional(),
  /** Полный набор ключей 1–3: пустая строка на месте ключа очищает его. */
  keys: z.array(z.string().trim().max(20_000)).max(3).optional(),
  clearKeys: z.boolean().optional(),
}).superRefine((data, ctx) => {
  if (data.clearKeys && data.apiKey?.trim()) {
    ctx.addIssue({
      code: "custom",
      message: "Нельзя одновременно передать новый ключ и очистить ключи",
      path: ["apiKey"],
    });
  }
  if (data.clearKeys && data.keys?.some(key => key.trim())) {
    ctx.addIssue({
      code: "custom",
      message: "Нельзя одновременно передать новые ключи и очистить ключи",
      path: ["keys"],
    });
  }
});

const testSchema = z.object({
  baseUrl: freeUrl.optional(),
  model: z.string().trim().max(300).optional(),
  provider: z.string().trim().max(120).optional(),
  apiKey: z.string().trim().max(20_000).optional(),
});

export type AdminAiFreeRouteDeps = {
  save: typeof savePlatformEnv;
  testAi: typeof testProviderConnection;
};

export async function registerAdminAiFreeRoutes(
  app: FastifyInstance,
  overrides: Partial<AdminAiFreeRouteDeps> = {},
) {
  const deps: AdminAiFreeRouteDeps = {
    save: savePlatformEnv,
    testAi: testProviderConnection,
    ...overrides,
  };

  app.get("/api/admin/ai/free", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    return { free: freeModelStatus() };
  });

  app.post("/api/admin/ai/free", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);

    const parsed = freeSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте Base URL, модель и ключ" });
    }

    const values: Record<string, string> = {};
    if (parsed.data.baseUrl !== undefined) values.PLATFORM_AI_FREE_BASE_URL = parsed.data.baseUrl;
    if (parsed.data.model !== undefined) values.PLATFORM_AI_FREE_MODEL = parsed.data.model;
    if (parsed.data.provider !== undefined) values.PLATFORM_AI_FREE_PROVIDER = parsed.data.provider;
    if (parsed.data.apiKey?.trim()) values.PLATFORM_AI_FREE_KEY_1 = parsed.data.apiKey;
    if (parsed.data.keys) {
      parsed.data.keys.forEach((key, index) => {
        values[KEY_NAMES[index]!] = key;
      });
    }
    if (parsed.data.clearKeys) {
      for (const name of KEY_NAMES) values[name] = "";
    }
    if (!Object.keys(values).length) {
      return reply.code(400).send({ error: "Нечего сохранять: передайте Base URL, модель, провайдера или ключ" });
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
        free: true,
        saved: result.saved.join(", "),
        cleared: result.cleared.join(", "),
        model: parsed.data.model ?? null,
        provider: parsed.data.provider ?? null,
      },
    });

    return { saved: true, free: freeModelStatus() };
  });

  /**
   * Проверка черновика до сохранения: адрес, модель и ключ из формы. Пустые поля берутся из
   * сохранённой настройки, поэтому «проверить» работает и без повторной вставки секрета.
   */
  app.post("/api/admin/ai/free/test", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);

    const parsed = testSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте адрес и модель" });
    }

    const saved = getFreeModelConfig();
    const baseUrl = parsed.data.baseUrl?.trim() || saved?.baseUrl || "";
    const model = parsed.data.model?.trim() || saved?.model || "";
    if (!baseUrl || !model) {
      return reply.code(400).send({ error: "Укажите Base URL и модель бесплатной модели" });
    }

    return deps.testAi({
      provider: parsed.data.provider?.trim() || saved?.providerName || "Agnes AI",
      baseUrl,
      model,
      token: parsed.data.apiKey?.trim() || saved?.keys[0],
    });
  });
}
