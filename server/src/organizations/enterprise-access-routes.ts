import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireUser } from "../auth/auth.js";
import {
  EnterpriseAccessError,
  acceptEnterpriseAccess,
  enterpriseAccessStatus,
  listUserEnterpriseAccess,
} from "./enterprise-access.js";

/**
 * Страница входа в «Интерпрайз» (`/enterprise`): клиент видит свой доступ и
 * активирует ссылку из письма. Маршруты работают под обычной сессией пользователя;
 * изменяющий запрос закрыт общим same-origin guard.
 */

const acceptSchema = z.object({ token: z.string().trim().min(8, "Вставьте ссылку или код из письма").max(300) }).strict();

export async function registerEnterpriseAccessRoutes(app: FastifyInstance) {
  app.get("/api/enterprise-access/me", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    return {
      access: await enterpriseAccessStatus(user.id, user.email),
      items: await listUserEnterpriseAccess(user.id, user.email),
    };
  });

  app.post("/api/enterprise-access/accept", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const parsed = acceptSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Вставьте ссылку или код из письма", code: "TOKEN_REQUIRED" });
    }
    try {
      const result = await acceptEnterpriseAccess({
        token: parsed.data.token,
        user: { id: user.id, email: user.email },
        ip: request.ip,
      });
      return {
        ...result,
        access: await enterpriseAccessStatus(user.id, user.email),
      };
    } catch (error) {
      if (error instanceof EnterpriseAccessError) {
        return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      }
      throw error;
    }
  });
}
