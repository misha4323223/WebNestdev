import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "../routes/admin.js";
import { applyNoStoreToReply } from "../routes/cache-headers.js";
import { recordAudit } from "../security/audit-journal.js";
import { getAbuseComplaint, listAbuseComplaints, updateAbuseComplaintStatus } from "./store.js";
import { ABUSE_STATUSES } from "./types.js";

/**
 * Админские ручки жалоб для внешнего админ-приложения. Вход — только админ-сессия
 * (`Authorization: Bearer`), как у остальных `/api/admin/*`. Жалоба не меняет сайт сама:
 * приостановка сайта остаётся отдельным действием `POST /api/admin/hosting/sites/:id/suspend`.
 */

const listQuery = z.object({
  status: z.enum(ABUSE_STATUSES).optional(),
  siteId: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).max(100_000).optional().default(0),
});

const paramsSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9-]{8,64}$/) });

const patchBody = z.object({
  status: z.enum(ABUSE_STATUSES),
  note: z.string().trim().max(2000, "Заметка слишком длинная").optional(),
}).strict();

export async function registerAbuseAdminRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/admin/abuse/complaints", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    applyNoStoreToReply(reply);
    const parsed = listQuery.safeParse(request.query ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: "Проверьте параметры: status, siteId, limit (1–200), offset",
        code: "INVALID_QUERY",
      });
    }
    const result = await listAbuseComplaints(parsed.data);
    return {
      complaints: result.complaints,
      total: result.total,
      limit: parsed.data.limit,
      offset: parsed.data.offset,
    };
  });

  app.get("/api/admin/abuse/complaints/:id", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    applyNoStoreToReply(reply);
    const params = paramsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Некорректный номер жалобы", code: "INVALID_ID" });
    const complaint = await getAbuseComplaint(params.data.id);
    if (!complaint) return reply.code(404).send({ error: "Жалоба не найдена", code: "COMPLAINT_NOT_FOUND" });
    return { complaint };
  });

  app.patch("/api/admin/abuse/complaints/:id", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    applyNoStoreToReply(reply);
    const params = paramsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Некорректный номер жалобы", code: "INVALID_ID" });
    const body = patchBody.safeParse(request.body ?? {});
    if (!body.success) {
      return reply.code(400).send({
        error: body.error.issues[0]?.message || "Нужен статус: new, reviewing, resolved или rejected",
        code: "INVALID_STATUS",
      });
    }
    const complaint = await updateAbuseComplaintStatus(params.data.id, {
      status: body.data.status,
      ...(body.data.note !== undefined ? { adminNote: body.data.note } : {}),
      adminId: admin.admin.id,
      adminLabel: admin.admin.email,
    });
    if (!complaint) return reply.code(404).send({ error: "Жалоба не найдена", code: "COMPLAINT_NOT_FOUND" });
    await recordAudit({
      action: "abuse.complaint.updated",
      actorType: "admin",
      actorId: admin.admin.id,
      actorLabel: admin.admin.email,
      target: complaint.id,
      targetLabel: complaint.targetHost,
      ip: request.ip,
      details: {
        status: complaint.status,
        ...(body.data.note ? { note: body.data.note } : {}),
      },
    });
    return { complaint };
  });
}
