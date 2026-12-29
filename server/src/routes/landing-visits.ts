import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { recordLandingVisit, landingVisitStats } from "../landing/visit-store.js";
import { landingVisitRateLimiter } from "../landing/rate-limit.js";
import { notifyLandingVisitor } from "../push/visitor-events.js";

/**
 * Посетители главной страницы.
 *
 * `POST /api/landing/visit` — публичная отметка из браузера: страница присылает анонимный id
 * один раз при первом заходе. Повторный заход с тем же id запись не создаёт и push не шлёт.
 * `GET /api/admin/landing-visits` — список и счётчики для удалённой админки (Bearer-сессия).
 */

const VISITOR_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

const visitSchema = z.object({
  visitorId: z.string().trim().regex(VISITOR_ID_RE, "Некорректный id посетителя"),
  path: z.string().trim().max(200).optional().default("/"),
  referrer: z.string().trim().max(500).optional().default(""),
  locale: z.string().trim().max(10).optional().default(""),
}).strict();

const statsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(30),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export async function registerLandingVisitsRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/landing/visit", async (request, reply) => {
    const parsed = visitSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? "Некорректная отметка о заходе",
        code: "VISIT_INVALID",
      });
    }
    const limited = landingVisitRateLimiter.check(request.ip);
    if (!limited.allowed) {
      const retryAfter = Math.max(1, Math.ceil(limited.retryAfterMs / 1000));
      return reply
        .code(429)
        .header("Retry-After", String(retryAfter))
        .send({ error: "Слишком много отметок. Повторите позже.", code: "LANDING_VISIT_RATE_LIMIT", retryAfter });
    }

    const body = parsed.data;
    const userAgent = String(request.headers["user-agent"] ?? "").replace(/\s+/g, " ").slice(0, 300);
    const result = await recordLandingVisit({
      visitorId: body.visitorId,
      ip: request.ip,
      path: body.path || "/",
      referrer: body.referrer,
      locale: body.locale,
      userAgent,
    });
    if (result.created) {
      void notifyLandingVisitor({
        visitorId: result.visit.visitorId,
        referrer: result.visit.referrer,
        locale: result.visit.locale,
      });
    }
    applyNoStoreToReply(reply);
    return reply.code(201).send({ ok: true, created: result.created });
  });

  app.get("/api/admin/landing-visits", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const parsed = statsQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "Проверьте days (1…90) и limit (1…200)", code: "BAD_REQUEST" });
    }
    return landingVisitStats(parsed.data);
  });
}
