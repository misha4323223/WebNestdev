import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { hostingSiteUrl } from "../hosting/config.js";
import { getSite, getSiteByProject } from "../hosting/site-store.js";
import { getProject } from "../project-store.js";
import { requireProject } from "../routes/hosting.js";
import { recordAudit } from "../security/audit-journal.js";
import { registerShowcaseAdminRoutes } from "./admin-routes.js";
import { removeShowcaseCoverFile, scheduleShowcaseCover, showcaseCoverFile } from "./cover.js";
import { newShowcaseEntryStatus } from "./settings.js";
import { notifyShowcaseRemoved, notifyShowcaseSubmitted } from "../push/moderation-events.js";
import {
  deleteShowcaseEntry,
  getShowcaseEntryBySite,
  listShowcaseEntries,
  upsertShowcaseEntry,
} from "./store.js";

/**
 * API витрины для владельца и публичной страницы: переключатель в «Публикации», публичный
 * список карточек. Модерация из внешней админки живёт рядом, в `admin-routes.ts`.
 * Модуль отдельный: хостинг о нём не знает, а карточка показывается только пока сайт в
 * статусе `live` и одобрен модератором.
 */

const paramsSchema = z.object({ id: z.string().min(1) });
const siteIdSchema = z.object({ siteId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/) });
const entryInputSchema = z.object({
  title: z.string().trim().min(2, "Название слишком короткое").max(80, "Название слишком длинное"),
  summary: z.string().trim().max(240, "Описание слишком длинное").optional().default(""),
  category: z.enum(["site", "shop", "app", "game"]).optional().default("site"),
  authorName: z.string().trim().max(40, "Подпись автора слишком длинная").optional().default(""),
});

const PUBLIC_LIMIT = 24;
const PUBLIC_SCAN_LIMIT = 60;

function isLive(site: { status: string; activeReleaseId: string | null } | null): boolean {
  return Boolean(site && site.status === "live" && site.activeReleaseId);
}

async function projectShowcaseState(projectId: string) {
  const [project, site] = await Promise.all([getProject(projectId), getSiteByProject(projectId)]);
  const entry = site ? await getShowcaseEntryBySite(site.id) : null;
  const live = isLive(site);
  return {
    live,
    url: live && site ? hostingSiteUrl(site.slug) : null,
    entry,
    defaults: {
      title: project?.name ?? "",
      summary: "",
      category: "site" as const,
      authorName: "",
    },
  };
}

export async function registerShowcaseRoutes(app: FastifyInstance): Promise<void> {
  // ─── публичные маршруты (без входа) ───────────────────────────────────────
  app.get("/api/showcase/sites", async () => {
    const entries = await listShowcaseEntries("approved", PUBLIC_SCAN_LIMIT);
    const items: Array<{
      siteId: string;
      title: string;
      summary: string;
      category: string;
      authorName: string;
      coverUrl: string;
      url: string;
      updatedAt: string;
    }> = [];
    for (const entry of entries) {
      if (items.length >= PUBLIC_LIMIT) break;
      const site = await getSite(entry.siteId);
      // Карточка живёт только пока сайт опубликован: снятие с публикации, блокировка
      // администратором или удаление скрывают её без отдельного действия владельца.
      if (!isLive(site)) continue;
      items.push({
        siteId: entry.siteId,
        title: entry.title,
        summary: entry.summary,
        category: entry.category,
        authorName: entry.authorName,
        coverUrl: entry.coverUrl || "",
        url: hostingSiteUrl(site!.slug),
        updatedAt: entry.updatedAt,
      });
    }
    return { entries: items };
  });

  app.get("/api/showcase/cover/:siteId", async (request, reply) => {
    const parsed = siteIdSchema.safeParse(request.params);
    if (!parsed.success) return reply.code(404).send({ error: "Обложка не найдена" });
    // Локальный файл отдаём только для существующей карточки: после выключения показа
    // старый снимок больше не доступен по прямой ссылке.
    if (!(await getShowcaseEntryBySite(parsed.data.siteId))) {
      return reply.code(404).send({ error: "Обложка не найдена" });
    }
    try {
      const bytes = await readFile(showcaseCoverFile(parsed.data.siteId));
      return reply
        .header("Content-Type", "image/jpeg")
        .header("Cache-Control", "public, max-age=300")
        .send(bytes);
    } catch {
      return reply.code(404).send({ error: "Обложка не найдена" });
    }
  });

  // ─── владелец проекта: переключатель в «Публикации» ───────────────────────
  app.get("/api/projects/:id/showcase", async (request, reply) => {
    const params = paramsSchema.parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    return projectShowcaseState(params.id);
  });

  app.put("/api/projects/:id/showcase", async (request, reply) => {
    const params = paramsSchema.parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    if (auth.role !== "owner") {
      return reply.code(403).send({ error: "Показ на витрине доступен только владельцу проекта", code: "OWNER_ONLY" });
    }
    const parsed = entryInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Некорректные данные", code: "INVALID_SHOWCASE" });
    }
    const site = await getSiteByProject(params.id);
    if (!site || site.userId !== auth.ownerId || !isLive(site)) {
      return reply.code(409).send({ error: "Сначала опубликуйте сайт", code: "SITE_NOT_LIVE" });
    }
    const existingEntry = await getShowcaseEntryBySite(site.id);
    const savedEntry = await upsertShowcaseEntry({
      siteId: site.id,
      projectId: site.projectId,
      userId: auth.ownerId,
      title: parsed.data.title,
      summary: parsed.data.summary,
      category: parsed.data.category,
      authorName: parsed.data.authorName,
      // В режиме премодерации новая карточка ждёт одобрения; статус существующей upsert сохраняет.
      status: newShowcaseEntryStatus(),
    });
    void notifyShowcaseSubmitted({
      siteId: site.id,
      title: parsed.data.title,
      ownerUserId: auth.ownerId,
      ownerEmail: auth.actor.email,
      status: savedEntry.status,
      created: existingEntry === null,
    });
    scheduleShowcaseCover({ siteId: site.id, userId: auth.ownerId, projectId: site.projectId, slug: site.slug });
    await recordAudit({
      action: "showcase.enabled",
      actorType: "user",
      actorId: auth.actor.id,
      actorLabel: auth.actor.email,
      target: site.id,
      targetLabel: parsed.data.title,
      ip: request.ip,
    }).catch(() => undefined);
    return projectShowcaseState(params.id);
  });

  app.delete("/api/projects/:id/showcase", async (request, reply) => {
    const params = paramsSchema.parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    if (auth.role !== "owner") {
      return reply.code(403).send({ error: "Показ на витрине доступен только владельцу проекта", code: "OWNER_ONLY" });
    }
    const site = await getSiteByProject(params.id);
    if (site) {
      const existingEntry = await getShowcaseEntryBySite(site.id);
      await deleteShowcaseEntry(site.id);
      await removeShowcaseCoverFile(site.id);
      if (existingEntry) {
        void notifyShowcaseRemoved({
          siteId: site.id,
          title: existingEntry.title,
          ownerUserId: auth.ownerId,
          ownerEmail: auth.actor.email,
        });
      }
      await recordAudit({
        action: "showcase.disabled",
        actorType: "user",
        actorId: auth.actor.id,
        actorLabel: auth.actor.email,
        target: site.id,
        targetLabel: site.slug,
        ip: request.ip,
      }).catch(() => undefined);
    }
    return projectShowcaseState(params.id);
  });

  // ─── модерация из внешней админки ─────────────────────────────────────────
  await registerShowcaseAdminRoutes(app);
}
