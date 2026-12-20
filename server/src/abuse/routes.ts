import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { recordAudit } from "../security/audit-journal.js";
import { notifyAbuseComplaint } from "./notify.js";
import { notifyAbuseComplaintCreated } from "../push/moderation-events.js";
import { complaintRateLimiter } from "./rate-limit.js";
import { createAbuseComplaint } from "./store.js";
import { resolveComplaintTarget } from "./target.js";
import { ABUSE_CATEGORIES } from "./types.js";

/**
 * Публичная форма жалобы: `POST /api/abuse/complaints`.
 *
 * Маршрут без входа: пожаловаться может любой человек, в том числе не пользователь
 * платформы. Защита — строгая схема полей, ловушка для ботов (`website`), лимит 5 жалоб за
 * 10 минут с IP и согласие на обработку данных. Адрес нормализуется и по возможности
 * привязывается к сайту; сама жалоба сохраняется даже для чужого или удалённого адреса.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const complaintSchema = z.object({
  url: z.string().trim().min(4, "Укажите адрес страницы").max(500, "Адрес слишком длинный"),
  category: z.enum(ABUSE_CATEGORIES, { error: "Неизвестная категория жалобы" }),
  description: z.string().trim().min(10, "Опишите нарушение подробнее").max(4000, "Описание слишком длинное"),
  evidence: z.string().trim().max(1000, "Ссылки и доказательства слишком длинные").optional().default(""),
  name: z.string().trim().max(120, "Имя слишком длинное").optional().default(""),
  contactEmail: z.string().trim().max(200).refine(
    value => value === "" || EMAIL_RE.test(value),
    "Некорректная почта для ответа",
  ).optional().default(""),
  goodFaith: z.boolean().refine(value => value === true, "Нужно подтвердить добросовестность жалобы"),
  personalDataConsent: z.boolean().refine(value => value === true, "Нужно согласие на обработку персональных данных"),
  /** Скрытое поле-ловушка: человек его не видит, бот заполняет. */
  website: z.string().max(200).optional().default(""),
}).strict();

export async function registerAbuseRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/abuse/complaints", async (request, reply) => {
    const parsed = complaintSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message || "Проверьте поля жалобы",
        code: "INVALID_COMPLAINT",
      });
    }
    const body = parsed.data;
    const limited = complaintRateLimiter.check(request.ip);
    if (!limited.allowed) {
      const retryAfter = Math.max(1, Math.ceil(limited.retryAfterMs / 1000));
      return reply
        .code(429)
        .header("Retry-After", String(retryAfter))
        .send({ error: "Слишком много жалоб. Повторите позже.", code: "ABUSE_RATE_LIMIT", retryAfter });
    }
    if (body.website.trim()) {
      // Ловушка сработала: отвечаем как на успех, но ничего не сохраняем.
      return reply.code(201).send({
        ok: true,
        complaint: { id: "", status: "new", createdAt: new Date().toISOString() },
      });
    }

    const target = await resolveComplaintTarget(body.url);
    if (!target) {
      return reply.code(400).send({
        error: "Укажите корректный адрес страницы (http или https)",
        code: "INVALID_URL",
      });
    }
    const complaint = await createAbuseComplaint({
      targetUrl: target.url,
      targetHost: target.hostname,
      targetKind: target.kind,
      siteId: target.siteId,
      siteSlug: target.siteSlug,
      siteOwnerId: target.siteOwnerId,
      category: body.category,
      description: body.description,
      evidence: body.evidence,
      name: body.name,
      contactEmail: body.contactEmail,
    });
    await recordAudit({
      action: "abuse.complaint.created",
      actorType: "system",
      actorId: "abuse-form",
      actorLabel: "Форма жалобы",
      target: complaint.id,
      targetLabel: complaint.targetHost,
      ip: request.ip,
      details: {
        category: complaint.category,
        targetKind: complaint.targetKind,
        siteId: complaint.siteId,
      },
    }).catch(() => undefined);
    // Письмо и push уходят в фоне и не задерживают ответ формы.
    void notifyAbuseComplaint(complaint);
    void notifyAbuseComplaintCreated(complaint);
    request.log.info(
      { complaintId: complaint.id, targetKind: complaint.targetKind, targetHost: complaint.targetHost },
      "abuse complaint accepted",
    );
    return reply.code(201).send({
      ok: true,
      complaint: {
        id: complaint.id,
        status: complaint.status,
        createdAt: complaint.createdAt,
        targetHost: complaint.targetHost,
        targetKind: complaint.targetKind,
      },
    });
  });
}
