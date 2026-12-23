import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireUser } from "../auth/auth.js";
import { publicBaseUrl } from "../auth/public-base-url.js";
import { isPlatformAdmin } from "../platform/admin.js";
import { isSameOriginRequest, sameOriginRefusal } from "../security/same-origin.js";
import { applyNoStoreToReply } from "../routes/cache-headers.js";
import {
  EnterpriseAccessError,
  listEnterpriseAccess,
  resendEnterpriseAccessInvite,
  revokeEnterpriseAccess,
  sendEnterpriseAccessInvite,
} from "./enterprise-access.js";

/**
 * Веб-кабинет владельца платформы: доступ к «Интерпрайзу» по почте.
 * Доступ — cookie-сессия администратора платформы и same-origin guard, как у
 * остальных маршрутов `/api/platform/*`. Удалённая админка использует те же
 * действия через `/api/admin/enterprise-access/*`.
 */

const inviteSchema = z.object({
  email: z.string().trim().email("Укажите почту клиента").max(200),
  note: z.string().trim().max(300).optional(),
}).strict();

const paramsSchema = z.object({ id: z.string().trim().min(1).max(120) });

function guard(request: FastifyRequest, reply: FastifyReply): boolean {
  applyNoStoreToReply(reply);
  if (!isSameOriginRequest(request)) {
    void reply.code(403).send({ error: sameOriginRefusal() });
    return false;
  }
  return true;
}

function refusal(reply: FastifyReply, error: unknown) {
  if (error instanceof EnterpriseAccessError) {
    return reply.code(error.statusCode).send({ error: error.message, code: error.code });
  }
  throw error;
}

export async function registerPlatformEnterpriseRoutes(app: FastifyInstance) {
  app.get("/api/platform/enterprise/access", async (request, reply) => {
    if (!guard(request, reply)) return;
    const user = await requireUser(request, reply);
    if (!user) return;
    if (!isPlatformAdmin(user)) {
      return reply.code(403).send({ error: "Доступы к «Интерпрайзу» видит только администратор платформы" });
    }
    return { items: await listEnterpriseAccess() };
  });

  app.post("/api/platform/enterprise/access", async (request, reply) => {
    if (!guard(request, reply)) return;
    const user = await requireUser(request, reply);
    if (!user) return;
    if (!isPlatformAdmin(user)) {
      return reply.code(403).send({ error: "Выдавать доступ к «Интерпрайзу» может только администратор платформы" });
    }
    const parsed = inviteSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте почту клиента" });
    }
    try {
      return await sendEnterpriseAccessInvite({
        email: parsed.data.email,
        note: parsed.data.note,
        baseUrl: publicBaseUrl(request),
        actor: { id: user.id, email: user.email, ip: request.ip, actorType: "user" },
      });
    } catch (error) {
      return refusal(reply, error);
    }
  });

  app.post("/api/platform/enterprise/access/:id/resend", async (request, reply) => {
    if (!guard(request, reply)) return;
    const user = await requireUser(request, reply);
    if (!user) return;
    if (!isPlatformAdmin(user)) {
      return reply.code(403).send({ error: "Отправлять доступ может только администратор платформы" });
    }
    const params = paramsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес запроса" });
    try {
      return await resendEnterpriseAccessInvite({
        id: params.data.id,
        baseUrl: publicBaseUrl(request),
        actor: { id: user.id, email: user.email, ip: request.ip, actorType: "user" },
      });
    } catch (error) {
      return refusal(reply, error);
    }
  });

  app.delete("/api/platform/enterprise/access/:id", async (request, reply) => {
    if (!guard(request, reply)) return;
    const user = await requireUser(request, reply);
    if (!user) return;
    if (!isPlatformAdmin(user)) {
      return reply.code(403).send({ error: "Отзывать доступ может только администратор платформы" });
    }
    const params = paramsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес запроса" });
    try {
      return await revokeEnterpriseAccess({
        id: params.data.id,
        actor: { id: user.id, email: user.email, ip: request.ip, actorType: "user" },
      });
    } catch (error) {
      return refusal(reply, error);
    }
  });
}
