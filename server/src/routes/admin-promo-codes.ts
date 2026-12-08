import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { recordAudit } from "../security/audit-journal.js";
import {
  createPromoCode,
  deletePromoCode,
  generatePromoCode,
  getPromoCode,
  listPromoCodes,
  listPromoRedemptions,
  PromoCodeTakenError,
  promoCodesUsage,
  promoReady,
  promoUsage,
  updatePromoCode,
  type PromoCodePatch,
} from "../billing/promo-codes.js";
import {
  isValidPromoCodeShape,
  normalizePromoCode,
  promoAdminView,
  promoPlansFromInput,
  PROMO_MAX_DISCOUNT_PERCENT,
  PROMO_MIN_DISCOUNT_PERCENT,
  type PromoUsageCounts,
} from "../billing/promo-rules.js";

/**
 * Промокоды для внешней админки. Bearer-токен, как у остальных `/api/admin/*`: веб-панель
 * сюда не ходит, экран не нужен.
 *
 * Код показывается открытым только в ответе на создание. В базе лежит HMAC-хеш, поэтому
 * восстановить код из списка нельзя — потерянный код проще удалить и выпустить новый.
 * Удаление мягкое: счета и история погашений остаются, а код перестаёт приниматься.
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function normalizeInstant(value: string | null | undefined, edge: "start" | "end"): string | null {
  if (value === null || value === undefined) return null;
  const text = value.trim();
  if (!text) return null;
  if (DATE_ONLY.test(text)) return text + (edge === "start" ? "T00:00:00.000Z" : "T23:59:59.999Z");
  return new Date(text).toISOString();
}

function instantValid(value: string | null | undefined) {
  if (value === null || value === undefined) return true;
  const text = value.trim();
  if (!text) return true;
  return DATE_ONLY.test(text) || Number.isFinite(Date.parse(text));
}

const dateField = z.string().trim().min(1).max(40);

const createSchema = z.object({
  /** Необязательно: без кода сервер выпустит читаемый NEST-XXXX-XXXX. */
  code: z.string().trim().min(1).max(64).optional(),
  label: z.string().trim().max(120).optional(),
  discountPercent: z.coerce.number().int("Скидка — целое число процентов")
    .min(PROMO_MIN_DISCOUNT_PERCENT, "Скидка должна быть больше нуля")
    .max(PROMO_MAX_DISCOUNT_PERCENT, "Скидка — не больше 90%"),
  plans: z.array(z.enum(["pro", "team"])).max(2).optional(),
  startsAt: dateField.nullable().optional(),
  endsAt: dateField.nullable().optional(),
  maxRedemptions: z.coerce.number().int("Лимит применений — целое число").min(0).max(10_000_000).optional(),
  maxPerUser: z.coerce.number().int("Лимит на аккаунт — целое число").min(1).max(1000).optional(),
  enabled: z.boolean().optional(),
}).strict();

const patchSchema = z.object({
  label: z.string().trim().max(120).optional(),
  discountPercent: z.coerce.number().int("Скидка — целое число процентов")
    .min(PROMO_MIN_DISCOUNT_PERCENT, "Скидка должна быть больше нуля")
    .max(PROMO_MAX_DISCOUNT_PERCENT, "Скидка — не больше 90%")
    .optional(),
  plans: z.array(z.enum(["pro", "team"])).max(2).optional(),
  startsAt: dateField.nullable().optional(),
  endsAt: dateField.nullable().optional(),
  maxRedemptions: z.coerce.number().int("Лимит применений — целое число").min(0).max(10_000_000).optional(),
  maxPerUser: z.coerce.number().int("Лимит на аккаунт — целое число").min(1).max(1000).optional(),
  enabled: z.boolean().optional(),
}).strict();

const listQuerySchema = z.object({
  status: z.enum(["active", "scheduled", "expired", "disabled", "used_up", "deleted"]).optional(),
  plan: z.enum(["pro", "team"]).optional(),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
}).strict();

const ZERO: PromoUsageCounts = { applied: 0, reserved: 0, usedByUser: 0 };

function idFrom(params: unknown) {
  const value = (params as { id?: unknown } | undefined)?.id;
  return typeof value === "string" ? value.trim().slice(0, 64) : "";
}

function datesRefused(startsAt: string | null, endsAt: string | null) {
  if (startsAt && endsAt && Date.parse(startsAt) >= Date.parse(endsAt)) {
    return "Начало действия должно быть раньше окончания";
  }
  return "";
}

export async function registerAdminPromoCodesRoutes(app: FastifyInstance) {
  /** Список с фильтрами и счётчиками. Коды в ответе замаскированы. */
  app.get("/api/admin/promo-codes", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const parsed = listQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте фильтры" });
    const status = parsed.data.status;
    const now = new Date();
    const codes = await listPromoCodes({ includeDeleted: status === "deleted", limit: parsed.data.limit ?? 200 });
    const usage = await promoCodesUsage(codes.map(code => code.id), now);
    let promos = codes.map(code => promoAdminView(code, usage.get(code.id) ?? ZERO, now));
    if (status) promos = promos.filter(promo => promo.status === status);
    if (parsed.data.plan) {
      const plan = parsed.data.plan;
      promos = promos.filter(promo => promo.plans.length === 0 || promo.plans.includes(plan));
    }
    if (parsed.data.q) {
      const needle = parsed.data.q.toLowerCase();
      promos = promos.filter(promo => (promo.label + " " + promo.codeHint).toLowerCase().includes(needle));
    }
    return { promos, total: promos.length };
  });

  /** Один код: счётчики и последние погашения. */
  app.get("/api/admin/promo-codes/:id", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const id = idFrom(request.params);
    if (!id) return reply.code(400).send({ error: "Не указан промокод" });
    const code = await getPromoCode(id);
    if (!code) return reply.code(404).send({ error: "Промокод не найден" });
    const now = new Date();
    const usage = await promoUsage(code.id, "", now);
    return {
      promo: promoAdminView(code, usage, now),
      redemptions: await listPromoRedemptions(code.id, 100),
    };
  });

  /** Создание. Открытый код возвращается один раз — сохранить его нужно сразу. */
  app.post("/api/admin/promo-codes", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    if (!promoReady()) return reply.code(503).send({ error: "Промокоды не настроены: нужен ROBOKASSA_PASSWORD_2 или PROMO_CODE_SECRET" });
    const parsed = createSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте параметры промокода" });
    const body = parsed.data;
    if (!instantValid(body.startsAt) || !instantValid(body.endsAt)) {
      return reply.code(400).send({ error: "Дата должна быть в ISO или формате ГГГГ-ММ-ДД" });
    }
    const generated = generatePromoCode();
    const normalized = normalizePromoCode(body.code ?? generated);
    if (!isValidPromoCodeShape(normalized)) {
      return reply.code(400).send({ error: "Код: от 3 до 64 латинских букв и цифр" });
    }
    const startsAt = normalizeInstant(body.startsAt, "start");
    const endsAt = normalizeInstant(body.endsAt, "end");
    const refused = datesRefused(startsAt, endsAt);
    if (refused) return reply.code(400).send({ error: refused });

    let code;
    try {
      code = await createPromoCode({
        code: normalized,
        label: body.label ?? "",
        discountPercent: body.discountPercent,
        plans: promoPlansFromInput(body.plans),
        startsAt,
        endsAt,
        maxRedemptions: body.maxRedemptions ?? 0,
        maxPerUser: body.maxPerUser ?? 1,
        enabled: body.enabled !== false,
      });
    } catch (error) {
      if (error instanceof PromoCodeTakenError) return reply.code(409).send({ error: error.message });
      throw error;
    }
    await recordAudit({
      action: "billing.promo.created",
      actorType: "admin",
      actorId: auth.admin.id,
      actorLabel: auth.admin.email,
      target: code.id,
      targetLabel: code.codeHint,
      ip: request.ip,
      details: {
        discountPercent: code.discountPercent,
        plans: code.plans.join(",") || "all",
        maxRedemptions: code.maxRedemptions,
        maxPerUser: code.maxPerUser,
      },
    });
    return {
      promo: promoAdminView(code, ZERO),
      code: body.code ? normalized : generated,
      codeShownOnce: true,
    };
  });

  /** Правка: даты, тарифы, скидка, лимиты и включение. Сам код не меняется. */
  app.patch("/api/admin/promo-codes/:id", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const id = idFrom(request.params);
    if (!id) return reply.code(400).send({ error: "Не указан промокод" });
    const parsed = patchSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте параметры промокода" });
    const body = parsed.data;
    if (Object.keys(body).length === 0) return reply.code(400).send({ error: "Нет изменений" });
    if (!instantValid(body.startsAt) || !instantValid(body.endsAt)) {
      return reply.code(400).send({ error: "Дата должна быть в ISO или формате ГГГГ-ММ-ДД" });
    }
    const current = await getPromoCode(id);
    if (!current || current.deletedAt) return reply.code(404).send({ error: "Промокод не найден" });

    const patch: PromoCodePatch = {};
    if (body.label !== undefined) patch.label = body.label;
    if (body.discountPercent !== undefined) patch.discountPercent = body.discountPercent;
    if (body.plans !== undefined) patch.plans = promoPlansFromInput(body.plans);
    if (body.startsAt !== undefined) patch.startsAt = normalizeInstant(body.startsAt, "start");
    if (body.endsAt !== undefined) patch.endsAt = normalizeInstant(body.endsAt, "end");
    if (body.maxRedemptions !== undefined) patch.maxRedemptions = body.maxRedemptions;
    if (body.maxPerUser !== undefined) patch.maxPerUser = body.maxPerUser;
    if (body.enabled !== undefined) patch.enabled = body.enabled;
    const startsAt = patch.startsAt !== undefined ? patch.startsAt : current.startsAt;
    const endsAt = patch.endsAt !== undefined ? patch.endsAt : current.endsAt;
    const refused = datesRefused(startsAt, endsAt);
    if (refused) return reply.code(400).send({ error: refused });

    const updated = await updatePromoCode(id, patch);
    if (!updated) return reply.code(404).send({ error: "Промокод не найден" });
    await recordAudit({
      action: "billing.promo.updated",
      actorType: "admin",
      actorId: auth.admin.id,
      actorLabel: auth.admin.email,
      target: updated.id,
      targetLabel: updated.codeHint,
      ip: request.ip,
      details: {
        fields: Object.keys(body).join(","),
        discountPercent: updated.discountPercent,
        enabled: updated.enabled,
        plans: updated.plans.join(",") || "all",
      },
    });
    const now = new Date();
    return { promo: promoAdminView(updated, await promoUsage(updated.id, "", now), now) };
  });

  /** Удаление мягкое: код перестаёт приниматься, счета и история погашений остаются. */
  app.delete("/api/admin/promo-codes/:id", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const id = idFrom(request.params);
    if (!id) return reply.code(400).send({ error: "Не указан промокод" });
    const current = await getPromoCode(id);
    if (!current || current.deletedAt) return reply.code(404).send({ error: "Промокод не найден" });
    const deleted = await deletePromoCode(id);
    if (!deleted) return reply.code(404).send({ error: "Промокод не найден" });
    await recordAudit({
      action: "billing.promo.deleted",
      actorType: "admin",
      actorId: auth.admin.id,
      actorLabel: auth.admin.email,
      target: current.id,
      targetLabel: current.codeHint,
      ip: request.ip,
      details: { discountPercent: current.discountPercent },
    });
    return { deleted: true, id };
  });
}
