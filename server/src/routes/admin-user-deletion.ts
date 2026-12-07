import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { deletionPreview, deleteUserAccount, UserDeletionError } from "../account/user-deletion.js";

/**
 * Удаление аккаунта из внешней админки: предпросмотр и само действие.
 *
 * Предпросмотр ничего не меняет и в журнал не пишется — это взгляд на данные, а не операция.
 * Удаление требует `confirm: true`, строгого тела и подтверждённого режима: `account` убирает
 * только вход, `account_and_data` — ещё проекты, сайты и файлы. Активная работа блокирует
 * действие ответом 409 с теми же блокерами, что показывает предпросмотр.
 */

const paramsSchema = z.object({ id: z.string().min(1).max(100) });

const deleteSchema = z.object({
  confirm: z.literal(true),
  mode: z.enum(["account", "account_and_data"]),
  /** Причина попадает в журнал безопасности; обязательна для разбора спорных случаев. */
  reason: z.string().trim().min(3).max(500).nullable().optional(),
  /** Куда передать проекты. Пусто — платформе (владелец без входа). */
  transferProjectsToUserId: z.string().trim().min(1).max(100).nullable().optional(),
}).strict();

function sendDeletionError(reply: FastifyReply, error: unknown) {
  if (error instanceof UserDeletionError) {
    return reply.code(error.statusCode).send({
      error: error.message,
      code: error.code,
      ...(error.blockers.length ? { blockers: error.blockers } : {}),
    });
  }
  if (error instanceof z.ZodError) {
    return reply.code(400).send({ error: "Некорректный запрос", code: "BAD_REQUEST" });
  }
  throw error;
}

export async function registerAdminUserDeletionRoutes(app: FastifyInstance) {
  /** Показать, что именно будет удалено, и почему сейчас нельзя. */
  app.get("/api/admin/users/:id/deletion-preview", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const params = paramsSchema.parse(request.params);
    try {
      return await deletionPreview(params.id);
    } catch (error) {
      return sendDeletionError(reply, error);
    }
  });

  /**
   * Удалить аккаунт. Свой вход удалить нельзя: администратор потерял бы доступ к панели, а
   * восстановить его можно только ручной правкой базы. Администраторы живут в отдельной таблице
   * (`admin_users`), поэтому «последний администратор» этим маршрутом не удаляется вообще.
   */
  app.post("/api/admin/users/:id/delete", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);

    const params = paramsSchema.parse(request.params);
    if (params.id === auth.admin.id) {
      return reply.code(403).send({
        error: "Свой аккаунт удалить нельзя: это последний доступ к админке",
        code: "SELF_DELETE_FORBIDDEN",
      });
    }

    const parsed = deleteSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: "Нужно подтверждение: { confirm: true, mode: \"account\" | \"account_and_data\" }",
        code: "CONFIRM_REQUIRED",
      });
    }

    try {
      return await deleteUserAccount({
        userId: params.id,
        mode: parsed.data.mode,
        reason: parsed.data.reason ?? null,
        transferProjectsToUserId: parsed.data.transferProjectsToUserId ?? null,
        actor: { id: auth.admin.id, email: auth.admin.email },
        ip: request.ip,
      });
    } catch (error) {
      return sendDeletionError(reply, error);
    }
  });
}
