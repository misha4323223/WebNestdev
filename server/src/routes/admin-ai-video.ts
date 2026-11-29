import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { recordAudit } from "../security/audit-journal.js";
import { savePlatformEnv } from "../platform/platform-env.js";
import { getVideoGenerationConfig, videoGenerationStatus } from "../provider/video-generation.js";
import { videoCreditsPerSecond } from "../account/video-credits.js";
import { fetchVideoModelCatalog, creditsForKnownVideoModel } from "../provider/video-model-catalog.js";

const VIDEO_KEY_NAMES = ["PLATFORM_VIDEO_KEY_1", "PLATFORM_VIDEO_KEY_2", "PLATFORM_VIDEO_KEY_3"] as const;

const videoUrl = z.string().trim().max(500).refine(
  value => !value || /^https?:\/\/[^\s]+$/i.test(value),
  "Нужен адрес вида https://…",
);

/**
 * Генерация видео для внешней админки: тот же Bearer-вход, что у остальных `/api/admin/*`.
 * Секреты не возвращаются; `apiKey` при отсутствии сохраняет текущий ключ, `clearKeys` удаляет
 * все сохранённые ключи и возвращает чтение из окружения.
 */
const videoSchema = z.object({
  baseUrl: videoUrl.optional(),
  model: z.string().trim().max(300).optional(),
  provider: z.string().trim().max(120).optional(),
  apiKey: z.string().trim().max(20_000).optional(),
  clearKeys: z.boolean().optional(),
  /** Цена ролика в кредитах за секунду: 0 возвращает значение по умолчанию (13). */
  creditsPerSecond: z.number().finite().min(0).max(10_000).optional(),
}).superRefine((data, ctx) => {
  if (data.clearKeys && data.apiKey?.trim()) {
    ctx.addIssue({
      code: "custom",
      message: "Нельзя одновременно передать новый ключ и очистить ключи",
      path: ["apiKey"],
    });
  }
});

export type AdminAiVideoRouteDeps = {
  /** Каталог моделей: подменяется в тестах, чтобы не ходить в сеть. */
  listVideoModels: typeof fetchVideoModelCatalog;
};

export async function registerAdminAiVideoRoutes(
  app: FastifyInstance,
  overrides: Partial<AdminAiVideoRouteDeps> = {},
) {
  const deps: AdminAiVideoRouteDeps = { listVideoModels: fetchVideoModelCatalog, ...overrides };
  app.get("/api/admin/ai/video", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    return { video: { ...videoGenerationStatus(), creditsPerSecond: videoCreditsPerSecond() } };
  });

  app.post("/api/admin/ai/video", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);

    const parsed = videoSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте Base URL, модель и ключ" });
    }

    const values: Record<string, string> = {};
    if (parsed.data.baseUrl !== undefined) values.PLATFORM_VIDEO_BASE_URL = parsed.data.baseUrl;
    if (parsed.data.model !== undefined) values.PLATFORM_VIDEO_MODEL = parsed.data.model;
    if (parsed.data.provider !== undefined) values.PLATFORM_VIDEO_PROVIDER = parsed.data.provider;
    if (parsed.data.apiKey?.trim()) values.PLATFORM_VIDEO_KEY_1 = parsed.data.apiKey;
    if (parsed.data.clearKeys) {
      for (const name of VIDEO_KEY_NAMES) values[name] = "";
    }
    if (parsed.data.creditsPerSecond !== undefined) {
      // 0 — сброс к ставке по умолчанию: пустая строка удаляет значение панели.
      values.PLATFORM_VIDEO_CREDITS_PER_SECOND = parsed.data.creditsPerSecond > 0 ? String(parsed.data.creditsPerSecond) : "";
    } else if (parsed.data.model?.trim()) {
      // Выбрали модель из списка, а ставку не тронули: поднимаем её до безубытка этой модели,
      // если текущая ниже. Выше выставленную вручную ставку не понижаем.
      const recommended = creditsForKnownVideoModel(parsed.data.model);
      if (recommended !== null && videoCreditsPerSecond() < recommended) {
        values.PLATFORM_VIDEO_CREDITS_PER_SECOND = String(recommended);
      }
    }
    if (!Object.keys(values).length) {
      return reply.code(400).send({ error: "Нечего сохранять: передайте Base URL, модель, провайдера или ключ" });
    }

    const result = await savePlatformEnv(values);
    if (result.skipped.length) {
      return reply.code(400).send({ error: result.skipped.map(item => item.name + " — " + item.message).join("; ") });
    }

    await recordAudit({
      action: "platform.video.updated",
      actorType: "admin",
      actorId: auth.admin.id,
      actorLabel: auth.admin.email,
      ip: request.ip,
      details: {
        saved: result.saved.join(", "),
        cleared: result.cleared.join(", "),
        model: parsed.data.model ?? null,
        provider: parsed.data.provider ?? null,
        creditsPerSecond: parsed.data.creditsPerSecond ?? values.PLATFORM_VIDEO_CREDITS_PER_SECOND ?? null,
        autoCreditRate: parsed.data.creditsPerSecond === undefined && "PLATFORM_VIDEO_CREDITS_PER_SECOND" in values,
      },
    });

    return { saved: true, video: { ...videoGenerationStatus(), creditsPerSecond: videoCreditsPerSecond() } };
  });

  /**
   * Список моделей для выпадающего списка админки. Токен и адрес можно не передавать —
   * берутся сохранённые, поэтому форма работает в два шага: вставить токен, обновить список.
   */
  app.post("/api/admin/ai/video/models", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);

    const parsed = z.object({
      baseUrl: videoUrl.optional(),
      apiKey: z.string().trim().max(20_000).optional(),
    }).safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте Base URL и ключ" });
    }

    const saved = getVideoGenerationConfig();
    const baseUrl = parsed.data.baseUrl?.trim() || saved?.baseUrl || "";
    if (!baseUrl) return reply.code(400).send({ error: "Укажите Base URL сервиса видео" });
    const apiKey = parsed.data.apiKey?.trim() || saved?.keys[0] || "";

    const catalog = await deps.listVideoModels({ baseUrl, apiKey });
    return { baseUrl, models: catalog.models, warning: catalog.warning, source: catalog.source };
  });
}
