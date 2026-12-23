import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { publicBaseUrl } from "../auth/public-base-url.js";
import {
  EnterpriseAccessError,
  listEnterpriseAccess,
  resendEnterpriseAccessInvite,
  revokeEnterpriseAccess,
  sendEnterpriseAccessInvite,
} from "../organizations/enterprise-access.js";

/**
 * Доступ к «Интерпрайзу» для удалённой админки (Expo / Electron): только Bearer-токен
 * администратора, без cookie и без проверки Origin. Те же действия, что в веб-кабинете
 * владельца: список, выдача доступа по почте, повторная отправка и отзыв.
 */

const inviteSchema = z.object({
  email: z.string().trim().email("Укажите почту клиента").max(200),
  note: z.string().trim().max(300).optional(),
}).strict();

const paramsSchema = z.object({ id: z.string().trim().min(1).max(120) });

function refusal(reply: FastifyReply, error: unknown) {
  if (error instanceof EnterpriseAccessError) {
    return reply.code(error.statusCode).send({ error: error.message, code: error.code });
  }
  throw error;
}

export async function registerAdminEnterpriseAccessRoutes(app: FastifyInstance) {
  app.get("/api/admin/enterprise-access", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    return { items: await listEnterpriseAccess() };
  });

  app.post("/api/admin/enterprise-access", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const parsed = inviteSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте почту клиента", code: "ENTERPRISE_ACCESS_INVALID" });
    }
    try {
      return await sendEnterpriseAccessInvite({
        email: parsed.data.email,
        note: parsed.data.note,
        baseUrl: publicBaseUrl(request),
        actor: { id: auth.admin.id, email: auth.admin.email, ip: request.ip, actorType: "admin" },
      });
    } catch (error) {
      return refusal(reply, error);
    }
  });

  app.post("/api/admin/enterprise-access/:id/resend", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const params = paramsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес запроса", code: "ENTERPRISE_ACCESS_INVALID" });
    try {
      return await resendEnterpriseAccessInvite({
        id: params.data.id,
        baseUrl: publicBaseUrl(request),
        actor: { id: auth.admin.id, email: auth.admin.email, ip: request.ip, actorType: "admin" },
      });
    } catch (error) {
      return refusal(reply, error);
    }
  });

  app.delete("/api/admin/enterprise-access/:id", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const params = paramsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес запроса", code: "ENTERPRISE_ACCESS_INVALID" });
    try {
      return await revokeEnterpriseAccess({
        id: params.data.id,
        actor: { id: auth.admin.id, email: auth.admin.email, ip: request.ip, actorType: "admin" },
      });
    } catch (error) {
      return refusal(reply, error);
    }
  });
}
