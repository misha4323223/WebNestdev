import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { recordAudit } from "../security/audit-journal.js";
import {
  getPlatformError,
  listPlatformErrors,
  updatePlatformError,
} from "../platform-errors/store.js";
import {
  platformErrorCatalog,
  PLATFORM_ERROR_AREAS,
  PLATFORM_ERROR_SORTS,
  PLATFORM_ERROR_SOURCES,
  PLATFORM_ERROR_STATUSES,
  PLATFORM_ERROR_STATUS_FILTERS,
  type PlatformErrorArea,
  type PlatformErrorSort,
  type PlatformErrorSource,
  type PlatformErrorStatus,
  type PlatformErrorStatusFilter,
} from "../platform-errors/types.js";

/**
 * Ошибки платформы для удалённой админки (docs/ADMIN_API.md, раздел 18).
 *
 * Только API и только по админ-токену: отдельного веб-интерфейса в этом репозитории нет.
 * Список отдаёт группы одинаковых ошибок со счётчиком повторов и числом затронутых
 * пользователей, детали — последние случаи с id проектов и разговоров, PATCH меняет статус
 * разбора и заметку администратора. Каждое изменение статуса попадает в журнал безопасности.
 */

const querySchema = z.object({
  status: z.enum(PLATFORM_ERROR_STATUS_FILTERS).default("active"),
  area: z.enum(PLATFORM_ERROR_AREAS).optional(),
  source: z.enum(PLATFORM_ERROR_SOURCES).optional(),
  query: z.string().trim().max(120).optional(),
  days: z.coerce.number().int().min(0).max(365).default(0),
  sort: z.enum(PLATFORM_ERROR_SORTS).default("last_seen"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

const patchSchema = z.object({
  status: z.enum(PLATFORM_ERROR_STATUSES),
  note: z.string().trim().max(1000).optional(),
}).strict();

const idSchema = z.string().trim().regex(/^[A-Za-z0-9_-]{1,80}$/);

function badQuery(reply: FastifyReply, message: string) {
  return reply.code(400).send({
    error: message,
    catalog: platformErrorCatalog(),
  });
}

export async function registerAdminPlatformErrorRoutes(app: FastifyInstance) {
  app.get("/api/admin/platform-errors", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);

    const parsed = querySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      return badQuery(reply, parsed.error.issues[0]?.message ?? "Некорректный запрос");
    }
    const query = parsed.data;
    const result = await listPlatformErrors({
      status: query.status as PlatformErrorStatusFilter,
      area: query.area as PlatformErrorArea | undefined,
      source: query.source as PlatformErrorSource | undefined,
      query: query.query,
      days: query.days,
      sort: query.sort as PlatformErrorSort,
      limit: query.limit,
      offset: query.offset,
    });
    return {
      items: result.items,
      total: result.total,
      limit: result.limit,
      offset: result.offset,
      summary: result.summary,
      range: {
        status: query.status,
        area: query.area ?? null,
        source: query.source ?? null,
        query: query.query ?? "",
        days: query.days,
        sort: query.sort,
        limit: query.limit,
        offset: query.offset,
      },
      catalog: platformErrorCatalog(),
    };
  });

  app.get("/api/admin/platform-errors/:id", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);

    const id = idSchema.safeParse((request.params as { id?: unknown }).id);
    if (!id.success) return reply.code(400).send({ error: "Некорректный id ошибки" });
    const detail = await getPlatformError(id.data);
    if (!detail) return reply.code(404).send({ error: "Ошибка платформы не найдена" });
    return {
      item: detail.item,
      occurrences: detail.occurrences,
      occurrencesTotal: detail.occurrencesTotal,
      catalog: platformErrorCatalog(),
    };
  });

  app.patch("/api/admin/platform-errors/:id", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);

    const id = idSchema.safeParse((request.params as { id?: unknown }).id);
    if (!id.success) return reply.code(400).send({ error: "Некорректный id ошибки" });
    const parsed = patchSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? "Некорректный запрос",
        statuses: [...PLATFORM_ERROR_STATUSES],
      });
    }
    const existing = await getPlatformError(id.data);
    if (!existing) return reply.code(404).send({ error: "Ошибка платформы не найдена" });

    const status = parsed.data.status as PlatformErrorStatus;
    const updated = await updatePlatformError(id.data, { status, note: parsed.data.note });
    if (!updated) return reply.code(404).send({ error: "Ошибка платформы не найдена" });

    const previousStatus = existing.item.status;
    const noteChanged = parsed.data.note !== undefined && parsed.data.note !== existing.item.adminNote;
    if (status !== previousStatus || noteChanged) {
      await recordAudit({
        action: "platform.error.updated",
        actorType: "admin",
        actorId: auth.admin.id,
        actorLabel: auth.admin.email,
        target: updated.item.id,
        targetLabel: updated.item.title.slice(0, 200),
        ip: request.ip,
        details: {
          previousStatus,
          status,
          noteChanged,
          occurrences: updated.item.occurrences,
        },
      });
    }

    return { ok: true, item: updated.item };
  });
}
