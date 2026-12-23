import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { requireUser } from "../auth/auth.js";
import { getProject } from "../project-store.js";
import { hostingApiHost, hostingConfig, hostingSiteUrl } from "../hosting/config.js";
import { assertGlobalSiteLimit } from "../hosting/limits.js";
import { assertHostingSiteSlot } from "../hosting/site-quota.js";
import { hostSlugForDomain, normalizeHostingSlug } from "../hosting/slug.js";
import { startPublish, startRollback } from "../hosting/publisher.js";
import { removeCurrent, renameSiteDirectory } from "../hosting/paths.js";
import { reconcileSite } from "../hosting/reconcile.js";
import {
  createSite,
  getSite,
  getSiteByProject,
  getSiteBySlug,
  listReleases,
  markSiteDeleted,
  renameSiteSlug,
  restoreSite,
  suspendSite,
  unpublishSite,
  updateSeoSettings,
} from "../hosting/site-store.js";
import { HostingError, type HostingSite } from "../hosting/types.js";
import { recordAudit } from "../security/audit-journal.js";
import { requireAdmin } from "./admin.js";
import { previewHostTarget } from "../preview/preview-host.js";
import { withSiteLock } from "../hosting/site-lock.js";
import { domainsForSite, publicCustomDomain, customDomainForTls } from "../hosting/domain-service.js";
import { cachedCustomDomainForTls } from "../hosting/tls-ask-cache.js";
import { refreshCustomDomainsCaddy, requestCustomDomainCaddyRefresh } from "../hosting/caddy-refresh.js";
import { normalizeHostnameLookup } from "../hosting/domain-name.js";
import { customDomainsEnabled } from "../hosting/domain-config.js";
import { accountPlanFor } from "../billing/store.js";
import { projectBillingSubject } from "../organizations/subject.js";
import { customDomainLimitFor } from "../account/plans.js";
import { hostingProjectView, inspectHostingProject, unknownHostingProject } from "../hosting/project-mode.js";
import { hostingSeoView, runHostingSeoAudit } from "../hosting/seo/view.js";
import { refreshSeoOverlay, removeSeoOverlay } from "../hosting/seo/overlay.js";
import { normalizeSeoSettings, readSeoSettings, writeSeoSettings } from "../hosting/seo/settings.js";
import { accessRefusal, requestNeedsWrite, roleForProject } from "../collaboration/access-core.js";
import { renameWithinAddressLimit } from "../hosting/address-rate-guard.js";

/**
 * API хостинга. Панель работает только с проектом, а не с внутренним id сайта: у проекта
 * ровно один сайт, и это упрощает и права, и UI. Админские операции и `tls-ask` — отдельно.
 */

function publicSite(site: HostingSite, releases = false) {
  return {
    id: site.id,
    projectId: site.projectId,
    slug: site.slug,
    status: site.status,
    routingMode: site.routingMode ?? "spa",
    effectiveRoutingMode: site.effectiveRoutingMode ?? "spa",
    // `unpublished` — это зарезервированный адрес без текущей ссылки: показывать его как
    // рабочий URL значило бы обещать доступ, которого Caddy уже не отдаёт.
    url: site.status === "live" && site.activeReleaseId ? hostingSiteUrl(site.slug) : null,
    activeReleaseId: site.activeReleaseId,
    publishingReleaseId: site.publishingReleaseId,
    lastError: site.lastError,
    suspendReason: site.suspendReason,
    createdAt: site.createdAt,
    updatedAt: site.updatedAt,
    publishedAt: site.publishedAt,
    unpublishedAt: site.unpublishedAt,
    suspendedAt: site.suspendedAt,
    releases,
  };
}

function sendHostingError(reply: FastifyReply, error: unknown) {
  if (error instanceof HostingError) {
    return reply.code(error.statusCode).send({ error: error.message, code: error.code });
  }
  throw error;
}

export async function requireProject(request: unknown, reply: FastifyReply, projectId: string) {
  const req = request as { method?: string; url?: string };
  const user = await requireUser(request as never, reply as never);
  if (!user) return null;
  const project = await getProject(projectId);
  if (!project) {
    reply.code(404).send({ error: "Проект не найден" });
    return null;
  }
  const role = await roleForProject(project, user.id);
  if (!role) {
    reply.code(404).send({ error: "Проект не найден" });
    return null;
  }
  // Чтение логов, релизов и доменов доступно всем участникам; публикация, домены,
  // SEO-настройки и фоновые задания меняют сайт и доступны только владельцу.
  const action = requestNeedsWrite(req.method ?? "GET", req.url ?? "") ? "owner" : "read";
  const refusal = accessRefusal(role, action);
  if (refusal) {
    reply.code(refusal.status).send({ error: refusal.error, code: refusal.code });
    return null;
  }
  const billing = await projectBillingSubject(project);
  return {
    user: { ...user, id: project.userId },
    actor: user,
    project,
    role,
    ownerId: project.userId,
    /** Сайты, релизы, домены и квоты считаются по компании проекта, а не по создателю. */
    billingSubjectId: billing.subject,
    organizationId: billing.organizationId,
  };
}

export async function registerHostingRoutes(app: FastifyInstance) {
  app.get("/api/projects/:id/hosting", async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    const config = hostingConfig();
    const site = await getSiteByProject(params.id);
    // В истории показываем только сохранённые релизы: активный и предыдущий для отката.
    // Служебные строки (failed, deleted, building) не должны удлинять список.
    const allReleases = site ? await listReleases(site.id, 100) : [];
    const readyReleases = allReleases.filter(release => release.status === "ready");
    const activeId = site?.activeReleaseId ?? null;
    const releases = site
      ? [
          ...readyReleases.filter(release => release.id === activeId),
          ...readyReleases.filter(release => release.id !== activeId).slice(0, Math.max(0, config.limits.keepReleases - 1)),
        ]
      : [];
    const domainFeature = customDomainsEnabled();
    const ownDomains = site && site.userId === auth.billingSubjectId ? await domainsForSite(site.id) : [];
    const domains = domainFeature ? ownDomains.map(publicCustomDomain) : [];
    // Один тариф нужен и для доменов, и для состава релиза. Считаем его один раз.
    const plan = await accountPlanFor(auth.billingSubjectId);
    // Лимит считается по группам (apex + www — один домен), поэтому одного числа достаточно.
    const domainLimit = domainFeature && site && site.userId === auth.billingSubjectId
      ? customDomainLimitFor(plan)
      : 0;
    // Панель решает по этому ответу, что именно опубликует одна кнопка: статику или
    // статику с функциями. Публикатор использует тот же инспектор, поэтому UI не врёт.
    const inspected = await inspectHostingProject(auth.project).catch(() => unknownHostingProject());
    const project = hostingProjectView(inspected, plan);
    const seo = site && site.userId === auth.billingSubjectId
      ? await hostingSeoView({ site, domains: ownDomains, publicDomain: config.publicDomain })
      : null;
    return {
      enabled: config.enabled,
      domain: config.publicDomain,
      tlsMode: config.tlsMode,
      limits: config.limits,
      customDomains: { enabled: domainFeature, limit: domainLimit },
      domains,
      project,
      seo,
      site: site && site.userId === auth.billingSubjectId ? publicSite(site, true) : null,
      releases: site && site.userId === auth.billingSubjectId
        ? releases.map(release => ({
            id: release.id,
            status: release.status,
            kind: release.kind,
            bytes: release.bytes,
            files: release.files,
            createdAt: release.createdAt,
            readyAt: release.readyAt,
            error: release.error,
            buildLog: release.buildLog,
          }))
        : [],
    };
  });

  app.get("/api/projects/:id/hosting/seo", async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    const site = await getSiteByProject(params.id);
    if (!site || site.userId !== auth.billingSubjectId) return reply.code(404).send({ error: "Сайт не найден", code: "SITE_NOT_FOUND" });
    const config = hostingConfig();
    // Существующие active-домены учитываются и при выключенном feature flag: флаг
    // запрещает новые подключения, но не должен ломать canonical уже работающего сайта.
    const domains = await domainsForSite(site.id);
    return hostingSeoView({ site, domains, publicDomain: config.publicDomain });
  });

  app.patch("/api/projects/:id/hosting/seo", async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    const config = hostingConfig();
    if (!config.enabled) return reply.code(503).send({ error: "Публикация сейчас недоступна", code: "HOSTING_DISABLED" });
    const parsed = z.object({
      routingMode: z.enum(["auto", "static", "spa", "hybrid"]).optional(),
      trailingSlash: z.enum(["always", "never", "ignore"]).optional(),
      googleVerification: z.union([z.string().trim().max(128).regex(/^[A-Za-z0-9_-]+$/), z.null()]).optional(),
      yandexVerification: z.union([z.string().trim().max(128).regex(/^[A-Za-z0-9_-]+$/), z.null()]).optional(),
    }).safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "Некорректные SEO-настройки", code: "INVALID_SEO_SETTINGS" });
    }
    const body = parsed.data;
    const site = await getSiteByProject(params.id);
    if (!site || site.userId !== auth.billingSubjectId) return reply.code(404).send({ error: "Сайт не найден", code: "SITE_NOT_FOUND" });
    if (site.status === "deleted") return reply.code(410).send({ error: "Сайт удалён", code: "SITE_DELETED" });
    if (site.status === "suspended") return reply.code(409).send({ error: "Сайт снят администратором", code: "SITE_SUSPENDED" });
    if (body.routingMode === undefined && body.trailingSlash === undefined && body.googleVerification === undefined && body.yandexVerification === undefined) {
      return reply.code(400).send({ error: "Нет изменений", code: "INVALID_SEO_SETTINGS" });
    }
    const currentSettings = await readSeoSettings(site.slug, site.effectiveRoutingMode ?? "spa");
    const settings = normalizeSeoSettings({
      trailingSlash: body.trailingSlash ?? currentSettings.trailingSlash,
      // undefined — не трогать сохранённый токен; null — удалить проверку.
      googleVerification: body.googleVerification === null
        ? undefined
        : body.googleVerification ?? currentSettings.googleVerification,
      yandexVerification: body.yandexVerification === null
        ? undefined
        : body.yandexVerification ?? currentSettings.yandexVerification,
    });
    const effective = body.routingMode === undefined
      ? site.effectiveRoutingMode ?? "spa"
      : body.routingMode === "auto" ? site.effectiveRoutingMode ?? "spa" : body.routingMode;
    const updated = body.routingMode === undefined
      ? site
      : await updateSeoSettings({
          siteId: site.id,
          userId: auth.billingSubjectId,
          routingMode: body.routingMode,
          effectiveRoutingMode: effective,
        });
    if (!updated) return reply.code(404).send({ error: "Сайт не найден", code: "SITE_NOT_FOUND" });
    await writeSeoSettings(site.slug, settings);
    // Overlay и map общие для платформы и custom domains: обновляем сразу, чтобы политика
    // начала действовать без ожидания следующей публикации.
    await refreshSeoOverlay(updated).catch(() => undefined);
    await refreshCustomDomainsCaddy().catch(() => undefined);
    const domains = await domainsForSite(site.id);
    return hostingSeoView({ site: updated, domains, publicDomain: config.publicDomain });
  });

  app.post("/api/projects/:id/hosting/seo/audit", async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    const config = hostingConfig();
    if (!config.enabled) return reply.code(503).send({ error: "Публикация сейчас недоступна", code: "HOSTING_DISABLED" });
    const site = await getSiteByProject(params.id);
    if (!site || site.userId !== auth.billingSubjectId) return reply.code(404).send({ error: "Сайт не найден", code: "SITE_NOT_FOUND" });
    try {
      const domains = await domainsForSite(site.id);
      return await runHostingSeoAudit({ site, domains, publicDomain: config.publicDomain });
    } catch (error) {
      if (error instanceof HostingError) return sendHostingError(reply, error);
      return sendHostingError(reply, new HostingError("RELEASE_NOT_READY", error instanceof Error ? error.message : "Аудит не удался", 409));
    }
  });

  app.post("/api/projects/:id/hosting", async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    const config = hostingConfig();
    if (!config.enabled) return reply.code(503).send({ error: "Публикация сейчас недоступна", code: "HOSTING_DISABLED" });
    const body = z.object({ slug: z.string().trim().max(120).optional() }).parse(request.body ?? {});
    let requestedSlug: string | undefined;
    if (body.slug) {
      try {
        requestedSlug = normalizeHostingSlug(body.slug, config.publicDomain);
      } catch (error) {
        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error), code: "INVALID_SLUG" });
      }
    }
    try {
      const existing = await getSiteByProject(params.id);
      // Сайт должен создаваться на том узле, где лежат файлы проекта, иначе получится
      // запись, которую не сможет опубликовать ни один узел. При общем SANDBOX_DIR можно
      // оставить узел проекта: сборка прочитает общий каталог, а SITES_DIR общий отдельно.
      const siteNode = auth.project.node || config.nodeId;
      if (siteNode !== config.nodeId && !config.sharedStorage) {
        throw new HostingError(
          "PROJECT_REMOTE",
          "Проект закреплён за узлом " + siteNode + ". Создавайте сайт через узел проекта или включите общий SITES_DIR.",
          503,
        );
      }
      if (!existing || existing.status === "deleted") {
        await assertHostingSiteSlot(auth.billingSubjectId, await accountPlanFor(auth.billingSubjectId));
        await assertGlobalSiteLimit(config);
      }
      const site = await createSite({ projectId: params.id, userId: auth.billingSubjectId, nodeId: siteNode, slug: requestedSlug });
      await recordAudit({ action: "hosting.created", actorType: "user", actorId: auth.actor.id, actorLabel: auth.actor.email, target: site.id, targetLabel: site.slug, ip: request.ip }).catch(() => undefined);
      return reply.code(existing ? 200 : 201).send({ site: publicSite(site), enabled: config.enabled, domain: config.publicDomain });
    } catch (error) {
      return sendHostingError(reply, error);
    }
  });

  app.patch("/api/projects/:id/hosting/slug", async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    const config = hostingConfig();
    if (!config.enabled) return reply.code(503).send({ error: "Публикация сейчас недоступна", code: "HOSTING_DISABLED" });
    const body = z.object({ slug: z.string().trim().min(1).max(120) }).parse(request.body ?? {});
    let desired: string;
    try {
      desired = normalizeHostingSlug(body.slug, config.publicDomain);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error), code: "INVALID_SLUG" });
    }
    const site = await getSiteByProject(params.id);
    if (!site || site.userId !== auth.billingSubjectId || site.status === "deleted") {
      return reply.code(404).send({ error: "Сайт не найден", code: "SITE_NOT_FOUND" });
    }
    if (site.slug === desired) return publicSite(site);
    if (site.nodeId && site.nodeId !== config.nodeId && !config.sharedStorage) {
      return reply.code(503).send({ error: "Сайт закреплён за другим узлом; измените адрес через узел сайта", code: "PROJECT_REMOTE" });
    }
    try {
      const updated = await renameWithinAddressLimit({
        userId: site.userId,
        site,
        desiredSlug: desired,
        run: () => withSiteLock(site.id, async () => {
          const current = await getSite(site.id);
          if (!current || current.status === "deleted") throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
          if (current.slug !== site.slug) throw new HostingError("SLUG_TAKEN", "Адрес уже изменился, обновите страницу", 409);
          if (current.publishingReleaseId) {
            throw new HostingError("SITE_BUSY", "Дождитесь окончания публикации, затем измените адрес", 409);
          }
          let moved = false;
          try {
            moved = await renameSiteDirectory(current.slug, desired, config.sitesDir);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST") {
              throw new HostingError("SLUG_TAKEN", "Этот адрес уже занят", 409);
            }
            throw new HostingError("PUBLISH_FAILED", "Не удалось переименовать каталог сайта", 500);
          }
          try {
            return await renameSiteSlug({ siteId: current.id, expectedSlug: current.slug, slug: desired });
          } catch (error) {
            if (moved) {
              await renameSiteDirectory(desired, current.slug, config.sitesDir).catch(rollbackError => {
                console.error("[hosting] не удалось вернуть каталог после смены адреса", rollbackError);
              });
            }
            throw error;
          }
        }),
      });
      await refreshSeoOverlay(updated).catch(() => undefined);
      requestCustomDomainCaddyRefresh("site slug changed");
      await recordAudit({
        action: "hosting.slug.changed",
        actorType: "user",
        actorId: auth.actor.id,
        actorLabel: auth.actor.email,
        target: site.id,
        targetLabel: site.slug + " -> " + desired,
        ip: request.ip,
      }).catch(() => undefined);
      return publicSite(updated);
    } catch (error) {
      return sendHostingError(reply, error);
    }
  });

  app.post("/api/projects/:id/hosting/publish", async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    const site = await getSiteByProject(params.id);
    if (!site || site.userId !== auth.billingSubjectId) return reply.code(404).send({ error: "Сначала создайте сайт", code: "SITE_NOT_FOUND" });
    try {
      const started = await startPublish(site.id, auth.user.id, { id: auth.actor.id, email: auth.actor.email }, auth.billingSubjectId);
      await recordAudit({ action: "hosting.publish.requested", actorType: "user", actorId: auth.actor.id, actorLabel: auth.actor.email, target: site.id, targetLabel: site.slug, ip: request.ip }).catch(() => undefined);
      return reply.code(202).send({
        site: publicSite(started.site),
        release: { id: started.release.id, status: started.release.status, kind: started.release.kind, createdAt: started.release.createdAt },
      });
    } catch (error) {
      return sendHostingError(reply, error);
    }
  });

  app.post("/api/projects/:id/hosting/releases/:releaseId/rollback", async (request, reply) => {
    const params = z.object({ id: z.string().min(1), releaseId: z.string().min(1) }).parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    const site = await getSiteByProject(params.id);
    if (!site || site.userId !== auth.billingSubjectId) return reply.code(404).send({ error: "Сайт не найден", code: "SITE_NOT_FOUND" });
    try {
      const activated = await startRollback(site.id, auth.user.id, params.releaseId, { id: auth.actor.id, email: auth.actor.email }, auth.billingSubjectId);
      await recordAudit({ action: "hosting.rolled.back", actorType: "user", actorId: auth.actor.id, actorLabel: auth.actor.email, target: site.id, targetLabel: site.slug + ": " + params.releaseId, ip: request.ip }).catch(() => undefined);
      return reply.send({
        site: publicSite(activated.site),
        release: { id: activated.release.id, status: activated.release.status, kind: activated.release.kind, createdAt: activated.release.createdAt },
      });
    } catch (error) {
      return sendHostingError(reply, error);
    }
  });

  app.post("/api/projects/:id/hosting/unpublish", async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    const site = await getSiteByProject(params.id);
    if (!site || site.userId !== auth.billingSubjectId || site.status === "deleted") return reply.code(404).send({ error: "Сайт не найден" });
    const siteAfter = await unpublishSite(site.id);
    // Сначала фиксируем намерение в БД, затем снимаем symlink. Если упасть между этими
    // шагами, reconcile увидит `unpublished` и уберёт current. Ответ 500, а не 200, если
    // снять ссылку не удалось: иначе UI сказал бы «снят», а сайт продолжал бы открываться.
    try {
      await removeCurrent(site.slug);
    } catch (error) {
      console.warn("[hosting] не удалось снять current", error);
      return reply.code(500).send({
        error: "Сайт снят в базе, но файловая ссылка не удалена. Повторите снятие; reconcile также повторит очистку.",
        code: "UNPUBLISH_FAILED",
      });
    }
    await removeSeoOverlay(site.slug).catch(() => undefined);
    requestCustomDomainCaddyRefresh("site unpublished");
    await recordAudit({ action: "hosting.unpublished", actorType: "user", actorId: auth.actor.id, actorLabel: auth.actor.email, target: site.id, targetLabel: site.slug, ip: request.ip }).catch(() => undefined);
    return siteAfter ? publicSite(siteAfter) : { removed: true };
  });

  app.delete("/api/projects/:id/hosting", async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    const site = await getSiteByProject(params.id);
    if (!site || site.userId !== auth.billingSubjectId) return reply.code(404).send({ error: "Сайт не найден" });
    await markSiteDeleted(site.id);
    await removeSeoOverlay(site.slug).catch(() => undefined);
    requestCustomDomainCaddyRefresh("site deleted");
    await reconcileSite(site.id).catch(error => console.warn("[hosting] не удалось удалить файлы сайта", error));
    await recordAudit({ action: "hosting.deleted", actorType: "user", actorId: auth.actor.id, actorLabel: auth.actor.email, target: site.id, targetLabel: site.slug, ip: request.ip }).catch(() => undefined);
    return { deleted: true };
  });

  app.get("/api/projects/:id/hosting/releases/:releaseId/log", async (request, reply) => {
    const params = z.object({ id: z.string().min(1), releaseId: z.string().min(1) }).parse(request.params);
    const auth = await requireProject(request, reply, params.id);
    if (!auth) return;
    const site = await getSiteByProject(params.id);
    if (!site || site.userId !== auth.billingSubjectId) return reply.code(404).send({ error: "Сайт не найден" });
    const releases = await listReleases(site.id, 100);
    const release = releases.find(item => item.id === params.releaseId);
    if (!release) return reply.code(404).send({ error: "Релиз не найден" });
    return { id: release.id, status: release.status, error: release.error, buildLog: release.buildLog };
  });

  /**
   * Общий TLS-ask для двух поддоменных пространств (preview и hosting). У Caddy один
   * глобальный `on_demand_tls.ask`, поэтому endpoint обязан знать оба вида имён. Для
   * `draft`/`unpublished`/`suspended` сертификат не выдаётся: сайт ещё не должен быть
   * доступен, а лимит Let's Encrypt нельзя тратить на неопубликованное.
   */
  const tlsAsk = async (request: { query: unknown }, reply: FastifyReply) => {
    const parsed = z.object({ domain: z.string().min(1).max(255) }).safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "Не передан domain" });
    const host = parsed.data.domain;
    const config = hostingConfig();
    // Отдельный API-хост не привязан к slug сайта: сертификат на него нужен, когда
    // wildcard-сниппет ещё не установлен (dev/новая нода).
    const apiHost = hostingApiHost();
    if (apiHost && normalizeHostnameLookup(host) === apiHost) {
      return reply.send({ allowed: true, host: apiHost, kind: "api-host" });
    }
    const slug = hostSlugForDomain(host, config.publicDomain);
    if (slug) {
      const site = await getSiteBySlug(slug);
      if (!site || site.status !== "live" || !site.activeReleaseId) return reply.code(404).send({ error: "Сайт не найден" });
      return reply.send({ allowed: true, host, kind: "site" });
    }
    const customHost = normalizeHostnameLookup(host);
    // Проверяем существующие домены независимо от feature flag: выключение флага должно
    // запрещать новые подключения, но не обрывать продление сертификатов уже активных сайтов.
    if (customHost) {
      const domain = await cachedCustomDomainForTls(customHost, customDomainForTls);
      if (domain) {
        const site = await getSite(domain.siteId);
        if (site?.status === "live" && site.activeReleaseId) {
          return reply.send({ allowed: true, host: customHost, kind: "custom-domain" });
        }
      }
    }
    const preview = previewHostTarget(host);
    if (!preview) return reply.code(404).send({ error: "Этот адрес не обслуживается" });
    const project = await getProject(preview.projectId);
    if (!project) return reply.code(404).send({ error: "Проект не найден" });
    return reply.send({ allowed: true, host, kind: "preview" });
  };
  app.get("/api/tls-ask", tlsAsk);
  app.get("/api/hosting/tls-ask", tlsAsk);

  // ─── admin ────────────────────────────────────────────────────────────────
  // Админ-маршруты используют Bearer-токен (как остальной /api/admin), а не cookie.
  app.get("/api/admin/hosting", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    const { listSites, hostingSummary } = await import("../hosting/site-store.js");
    const sites = await listSites({ limit: 500 });
    return { summary: await hostingSummary(), sites: sites.map(site => publicSite(site)) };
  });

  app.post("/api/admin/hosting/sites/:siteId/suspend", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    const params = z.object({ siteId: z.string().min(1) }).parse(request.params);
    const body = z.object({ reason: z.string().trim().min(3).max(500) }).parse(request.body);
    const current = await getSite(params.siteId);
    if (!current) return reply.code(404).send({ error: "Сайт не найден" });
    if (current.status === "deleted") return reply.code(410).send({ error: "Удалённый сайт нельзя приостановить", code: "SITE_DELETED" });
    const site = await suspendSite(params.siteId, body.reason);
    if (!site) return reply.code(404).send({ error: "Сайт не найден" });
    try {
      await removeCurrent(site.slug);
    } catch (error) {
      console.warn("[hosting] suspend: current не снят", error);
      return reply.code(500).send({
        error: "Сайт приостановлен в базе, но current не удалён. Повторите suspend или проверьте SITES_DIR.",
        code: "UNPUBLISH_FAILED",
      });
    }
    await removeSeoOverlay(site.slug).catch(() => undefined);
    requestCustomDomainCaddyRefresh("site suspended");
    await recordAudit({ action: "hosting.suspended", actorType: "admin", actorId: admin.admin.id, actorLabel: admin.admin.email, target: site.id, targetLabel: site.slug + ": " + body.reason, ip: request.ip });
    return publicSite(site);
  });

  app.post("/api/admin/hosting/sites/:siteId/restore", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    const params = z.object({ siteId: z.string().min(1) }).parse(request.params);
    const current = await getSite(params.siteId);
    if (!current) return reply.code(404).send({ error: "Сайт не найден" });
    if (current.status === "deleted") return reply.code(410).send({ error: "Удалённый сайт нельзя восстановить; создайте его заново", code: "SITE_DELETED" });
    const site = await restoreSite(params.siteId);
    if (!site) return reply.code(404).send({ error: "Сайт не найден" });
    // Возвращаем current только если активный релиз действительно есть на диске.
    const { restoreCurrent } = await import("../hosting/paths.js");
    if (site.activeReleaseId) await restoreCurrent(site.slug, site.activeReleaseId).catch(() => undefined);
    await refreshSeoOverlay(site).catch(() => undefined);
    requestCustomDomainCaddyRefresh("site restored");
    await recordAudit({ action: "hosting.restored", actorType: "admin", actorId: admin.admin.id, actorLabel: admin.admin.email, target: site.id, targetLabel: site.slug, ip: request.ip });
    return publicSite(site);
  });

  app.get("/api/admin/hosting/sites/:siteId/releases", async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    const params = z.object({ siteId: z.string().min(1) }).parse(request.params);
    const site = await getSite(params.siteId);
    if (!site) return reply.code(404).send({ error: "Сайт не найден" });
    const releases = await listReleases(site.id, 100);
    return { site: publicSite(site), releases };
  });
}
