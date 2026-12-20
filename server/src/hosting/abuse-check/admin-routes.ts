import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "../../routes/admin.js";
import { applyNoStoreToReply } from "../../routes/cache-headers.js";
import { getHostingAbuseCheck, listHostingAbuseChecks } from "./store.js";
import { runAbuseCheckForSite } from "./service.js";

/**
 * Админские ручки автопроверки опубликованных сайтов.
 * Только чтение результатов и ручной повторный запуск; доступ — как у остальных
 * `/api/admin/*`: Bearer-токен администратора, ответы без кэширования.
 */

const listQuerySchema = z.object({
  status: z.enum(["clean", "suspicious", "blocked", "error"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const siteIdSchema = z.string().trim().min(1).max(100);

export async function registerHostingAbuseCheckAdminRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/admin/hosting/abuse-checks", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    applyNoStoreToReply(reply);
    const parsed = listQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "Неверные параметры запроса", code: "INVALID_QUERY" });
    }
    const limit = parsed.data.limit ?? 50;
    const offset = parsed.data.offset ?? 0;
    const result = await listHostingAbuseChecks({
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
      limit,
      offset,
    });
    return { checks: result.checks, total: result.total, limit, offset };
  });

  app.get("/api/admin/hosting/abuse-checks/:siteId", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    applyNoStoreToReply(reply);
    const parsed = siteIdSchema.safeParse((request.params as { siteId?: unknown }).siteId);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Неверный ID сайта", code: "INVALID_SITE_ID" });
    }
    const check = await getHostingAbuseCheck(parsed.data);
    if (!check) return reply.code(404).send({ error: "Проверка не найдена", code: "ABUSE_CHECK_NOT_FOUND" });
    return { check };
  });

  app.post("/api/admin/hosting/abuse-checks/:siteId/run", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    applyNoStoreToReply(reply);
    const parsed = siteIdSchema.safeParse((request.params as { siteId?: unknown }).siteId);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Неверный ID сайта", code: "INVALID_SITE_ID" });
    }
    try {
      const check = await runAbuseCheckForSite(parsed.data, {
        ignoreDisabled: true,
        actor: {
          type: "admin",
          id: admin.admin.id,
          label: admin.admin.email,
          ...(request.ip ? { ip: request.ip } : {}),
        },
      });
      if (!check) {
        return reply.code(404).send({
          error: "У сайта нет готового активного релиза для проверки",
          code: "NO_ACTIVE_RELEASE",
        });
      }
      return { check };
    } catch (error) {
      console.warn("[hosting] ручной запуск автопроверки не выполнен", error instanceof Error ? error.message : error);
      return reply.code(500).send({ error: "Не удалось выполнить проверку", code: "ABUSE_CHECK_FAILED" });
    }
  });
}
