import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getUser } from "../auth/auth-store.js";
import { hostingSiteUrl } from "../hosting/config.js";
import { getSite } from "../hosting/site-store.js";
import { getProject } from "../project-store.js";
import { requireAdmin } from "../routes/admin.js";
import { recordAudit } from "../security/audit-journal.js";
import { getShowcaseSettings, saveShowcaseSettings, showcaseSettingsSchema } from "./settings.js";
import { getShowcaseEntryBySite, listShowcaseEntries, setShowcaseEntryStatus } from "./store.js";
import type { ShowcaseEntry } from "./types.js";

/**
 * Модерация витрины для внешней админки: Bearer-токен, как у остальных `/api/admin/*`.
 *
 * - список с фильтром по статусу, поиском и счётчиками — для очереди проверки и реестра;
 * - карточка одного сайта — для экрана проверки;
 * - смена статуса (`approved` / `pending` / `hidden`) с причиной скрытия для владельца;
 * - режим модерации: `post` — карточка видна сразу, `pre` — ждёт одобрения.
 *
 * Публичный список витрины по-прежнему отдаёт только `approved` и живые сайты, поэтому
 * скрытие и премодерация не требуют отдельных проверок на фронтенде витрины.
 */

const siteIdSchema = z.object({ siteId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/) });
const listQuerySchema = z.object({
  status: z.enum(["all", "pending", "approved", "hidden"]).optional().default("all"),
  q: z.string().trim().max(100).optional().default(""),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0),
});
const statusBodySchema = z.object({
  status: z.enum(["approved", "pending", "hidden"], { message: "Статус: approved, pending или hidden" }),
  reason: z.string().trim().max(300, "Причина не длиннее 300 символов").optional().default(""),
});

const ADMIN_SCAN_LIMIT = 500;

/** Карточка для админки: запись, сайт, проект и владелец одним объектом. */
async function adminEntry(entry: ShowcaseEntry) {
  const [site, project, owner] = await Promise.all([
    getSite(entry.siteId),
    getProject(entry.projectId),
    getUser(entry.userId),
  ]);
  const live = Boolean(site && site.status === "live" && site.activeReleaseId);
  return {
    ...entry,
    site: site
      ? { slug: site.slug, status: site.status, live, url: live ? hostingSiteUrl(site.slug) : null }
      : null,
    project: project ? { id: project.id, name: project.name } : null,
    owner: owner ? { id: owner.id, email: owner.email } : null,
  };
}

async function countsByStatus() {
  const all = await listShowcaseEntries(undefined, ADMIN_SCAN_LIMIT);
  const counts = { all: all.length, pending: 0, approved: 0, hidden: 0 };
  for (const entry of all) counts[entry.status] += 1;
  return counts;
}

export async function registerShowcaseAdminRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/admin/showcase/settings", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    return { settings: getShowcaseSettings(), counts: await countsByStatus() };
  });

  app.post("/api/admin/showcase/settings", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    const parsed = showcaseSettingsSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Режим: post или pre" });
    }
    try {
      await saveShowcaseSettings(parsed.data);
    } catch (error) {
      return reply.code(500).send({ error: error instanceof Error ? error.message : String(error) });
    }
    await recordAudit({
      action: "showcase.settings",
      actorType: "admin",
      actorId: admin.admin.id,
      actorLabel: admin.admin.email,
      target: "showcase",
      targetLabel: parsed.data.mode,
      ip: request.ip,
      details: { mode: parsed.data.mode },
    }).catch(() => undefined);
    return { settings: getShowcaseSettings(), counts: await countsByStatus() };
  });

  app.get("/api/admin/showcase", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    const parsed = listQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Некорректные параметры списка" });
    }
    const { status, q, limit, offset } = parsed.data;
    const all = await listShowcaseEntries(undefined, ADMIN_SCAN_LIMIT);
    const counts = { all: all.length, pending: 0, approved: 0, hidden: 0 };
    for (const entry of all) counts[entry.status] += 1;
    const needle = q.toLowerCase();
    const filtered = all.filter(entry => {
      if (status !== "all" && entry.status !== status) return false;
      if (!needle) return true;
      return [entry.title, entry.summary, entry.authorName, entry.siteId, entry.projectId]
        .some(value => value.toLowerCase().includes(needle));
    });
    const page = filtered.slice(offset, offset + limit);
    return {
      settings: getShowcaseSettings(),
      counts,
      total: filtered.length,
      limit,
      offset,
      entries: await Promise.all(page.map(adminEntry)),
    };
  });

  app.get("/api/admin/showcase/:siteId", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    const params = siteIdSchema.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: "Карточка витрины не найдена" });
    const entry = await getShowcaseEntryBySite(params.data.siteId);
    if (!entry) return reply.code(404).send({ error: "Карточка витрины не найдена" });
    return { entry: await adminEntry(entry) };
  });

  app.post("/api/admin/showcase/:siteId/status", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    const params = siteIdSchema.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: "Карточка витрины не найдена" });
    const body = statusBodySchema.safeParse(request.body ?? {});
    if (!body.success) {
      return reply.code(400).send({ error: body.error.issues[0]?.message ?? "Некорректный статус" });
    }
    const note = body.data.status === "hidden" ? body.data.reason : "";
    const entry = await setShowcaseEntryStatus(params.data.siteId, body.data.status, note);
    if (!entry) return reply.code(404).send({ error: "Карточка витрины не найдена" });
    await recordAudit({
      action: "showcase.status",
      actorType: "admin",
      actorId: admin.admin.id,
      actorLabel: admin.admin.email,
      target: params.data.siteId,
      targetLabel: entry.title,
      ip: request.ip,
      details: { status: body.data.status, reason: note },
    }).catch(() => undefined);
    return { entry: await adminEntry(entry) };
  });
}
