import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import {
  deletePushSubscription,
  isExpoPushToken,
  normalizePushTopics,
  upsertPushSubscription,
} from "../push/push-store.js";

/**
 * Подписки админ-приложения на push-уведомления.
 *
 * Обе ручки закрыты админ-сессией: без неё знание Expo-токена не даёт ни подписаться, ни удалить
 * чужое устройство. Темы проверяются по списку платформы, неизвестные отбрасываются.
 */

const subscribeSchema = z.object({
  token: z.string().trim().min(1).max(255).refine(isExpoPushToken, "Некорректный Expo-токен"),
  platform: z.enum(["android", "ios", "web"]).optional().default("android"),
  deviceId: z.string().trim().min(1).max(200),
  deviceName: z.string().trim().max(200).optional().default(""),
  appVersion: z.string().trim().max(100).optional().default(""),
  topics: z.array(z.string()).max(50).optional().default([]),
});

const unsubscribeSchema = z.object({
  token: z.string().trim().min(1).max(255),
});

export async function registerAdminPushRoutes(app: FastifyInstance) {
  app.post("/api/admin/push/subscribe", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);

    const parsed = subscribeSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? "Некорректный запрос",
        code: "PUSH_SUBSCRIBE_INVALID",
      });
    }
    const body = parsed.data;
    const subscription = await upsertPushSubscription({
      token: body.token,
      adminId: auth.admin.id,
      platform: body.platform,
      deviceId: body.deviceId,
      deviceName: body.deviceName,
      appVersion: body.appVersion,
      topics: normalizePushTopics(body.topics),
    });
    return {
      ok: true,
      subscribed: true,
      subscription: { topics: subscription.topics },
    };
  });

  app.post("/api/admin/push/unsubscribe", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);

    const parsed = unsubscribeSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? "Нужен Expo-токен",
        code: "PUSH_UNSUBSCRIBE_INVALID",
      });
    }
    await deletePushSubscription(parsed.data.token);
    return { ok: true };
  });
}
