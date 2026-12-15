import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { recordAudit } from "../security/audit-journal.js";
import { savePlatformEnv } from "../platform/platform-env.js";
import { imageGenerationStatus } from "../provider/image-generation.js";

const IMAGE_KEY_NAMES = ["PLATFORM_IMAGE_KEY_1", "PLATFORM_IMAGE_KEY_2", "PLATFORM_IMAGE_KEY_3"] as const;
const FALLBACK_KEY_NAMES = [
  "PLATFORM_IMAGE_FALLBACK_KEY_1",
  "PLATFORM_IMAGE_FALLBACK_KEY_2",
  "PLATFORM_IMAGE_FALLBACK_KEY_3",
] as const;

const imageUrl = z.string().trim().max(500).refine(
  value => !value || /^https?:\/\/[^\s]+$/i.test(value),
  "Нужен адрес вида https://…",
);

/**
 * Резервная модель изображений. Основная может быть бесплатной и иногда не отвечать: тогда
 * картинку рисует эта точка входа, а цена для пользователя не меняется (те же 10 кредитов).
 * `null` в `fallback` очищает резерв целиком.
 */
const fallbackSchema = z.object({
  baseUrl: imageUrl.optional(),
  model: z.string().trim().max(300).optional(),
  provider: z.string().trim().max(120).optional(),
  apiKey: z.string().trim().max(20_000).optional(),
  clearKeys: z.boolean().optional(),
});

/**
 * Генерация изображений для внешней админки: тот же Bearer-вход, что у остальных
 * `/api/admin/*`. Секреты не возвращаются; `apiKey` при отсутствии сохраняет текущий ключ,
 * `clearKeys` удаляет все сохранённые ключи и возвращает чтение из окружения.
 */
const imageSchema = z.object({
  baseUrl: imageUrl.optional(),
  model: z.string().trim().max(300).optional(),
  provider: z.string().trim().max(120).optional(),
  apiKey: z.string().trim().max(20_000).optional(),
  clearKeys: z.boolean().optional(),
  fallback: fallbackSchema.nullable().optional(),
}).superRefine((data, ctx) => {
  if (data.clearKeys && data.apiKey?.trim()) {
    ctx.addIssue({
      code: "custom",
      message: "Нельзя одновременно передать новый ключ и очистить ключи",
      path: ["apiKey"],
    });
  }
  if (data.fallback && data.fallback.clearKeys && data.fallback.apiKey?.trim()) {
    ctx.addIssue({
      code: "custom",
      message: "Нельзя одновременно передать новый ключ резерва и очистить ключи резерва",
      path: ["fallback", "apiKey"],
    });
  }
});

export async function registerAdminAiImageRoutes(app: FastifyInstance) {
  app.get("/api/admin/ai/image", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    return { image: imageGenerationStatus() };
  });

  app.post("/api/admin/ai/image", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);

    const parsed = imageSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте Base URL, модель и ключ" });
    }

    const values: Record<string, string> = {};
    if (parsed.data.baseUrl !== undefined) values.PLATFORM_IMAGE_BASE_URL = parsed.data.baseUrl;
    if (parsed.data.model !== undefined) values.PLATFORM_IMAGE_MODEL = parsed.data.model;
    if (parsed.data.provider !== undefined) values.PLATFORM_IMAGE_PROVIDER = parsed.data.provider;
    if (parsed.data.apiKey?.trim()) values.PLATFORM_IMAGE_KEY_1 = parsed.data.apiKey;
    if (parsed.data.clearKeys) {
      for (const name of IMAGE_KEY_NAMES) values[name] = "";
    }
    const fallback = parsed.data.fallback;
    if (fallback === null) {
      values.PLATFORM_IMAGE_FALLBACK_BASE_URL = "";
      values.PLATFORM_IMAGE_FALLBACK_MODEL = "";
      values.PLATFORM_IMAGE_FALLBACK_PROVIDER = "";
      for (const name of FALLBACK_KEY_NAMES) values[name] = "";
    } else if (fallback) {
      if (fallback.baseUrl !== undefined) values.PLATFORM_IMAGE_FALLBACK_BASE_URL = fallback.baseUrl;
      if (fallback.model !== undefined) values.PLATFORM_IMAGE_FALLBACK_MODEL = fallback.model;
      if (fallback.provider !== undefined) values.PLATFORM_IMAGE_FALLBACK_PROVIDER = fallback.provider;
      if (fallback.apiKey?.trim()) values.PLATFORM_IMAGE_FALLBACK_KEY_1 = fallback.apiKey;
      if (fallback.clearKeys) {
        for (const name of FALLBACK_KEY_NAMES) values[name] = "";
      }
    }
    if (!Object.keys(values).length) {
      return reply.code(400).send({ error: "Нечего сохранять: передайте Base URL, модель, провайдера или ключ" });
    }

    const result = await savePlatformEnv(values);
    if (result.skipped.length) {
      return reply.code(400).send({ error: result.skipped.map(item => item.name + " — " + item.message).join("; ") });
    }

    const fallbackSaved = result.saved.filter(name => name.startsWith("PLATFORM_IMAGE_FALLBACK_"));
    const fallbackCleared = result.cleared.filter(name => name.startsWith("PLATFORM_IMAGE_FALLBACK_"));
    await recordAudit({
      action: "platform.image.updated",
      actorType: "admin",
      actorId: auth.admin.id,
      actorLabel: auth.admin.email,
      ip: request.ip,
      details: {
        saved: result.saved.join(", "),
        cleared: result.cleared.join(", "),
        model: parsed.data.model ?? null,
        provider: parsed.data.provider ?? null,
        fallbackSaved: fallbackSaved.join(", "),
        fallbackCleared: fallbackCleared.join(", "),
        fallbackModel: parsed.data.fallback?.model ?? (fallback === null ? null : undefined),
        fallbackProvider: parsed.data.fallback?.provider ?? (fallback === null ? null : undefined),
      },
    });

    return { saved: true, image: imageGenerationStatus() };
  });
}
