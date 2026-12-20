import { accountPlanFor } from "../billing/store.js";
import { customDomainLimitFor, type PlanId } from "../account/plans.js";
import { getProject } from "../project-store.js";
import { hostingConfig, hostingSiteUrl } from "./config.js";
import { requestCustomDomainCaddyRefresh } from "./caddy-refresh.js";
import { requestCustomDomainActivation } from "./domain-activation.js";
import { customDomainIp, customDomainTarget, customDomainsEnabled } from "./domain-config.js";
import type { DnsResolver } from "./domain-dns.js";
import { normalizeHostnameLookup } from "./domain-name.js";
import {
  createCustomDomains,
  domainsForSite,
  publicCustomDomain,
  setCanonicalForSite,
  verifyDomainGroup,
} from "./domain-service.js";
import { assertGlobalSiteLimit } from "./limits.js";
import { renameSiteDirectory } from "./paths.js";
import { startPublish } from "./publisher.js";
import { hostingProjectView, inspectHostingProject, unknownHostingProject, type HostingProjectView } from "./project-mode.js";
import { refreshSeoOverlay } from "./seo/overlay.js";
import { renameWithinAddressLimit } from "./address-rate-guard.js";
import { withSiteLock } from "./site-lock.js";
import { assertHostingSiteSlot } from "./site-quota.js";
import { createSite, getRelease, getSite, getSiteByProject, listReleases, renameSiteSlug } from "./site-store.js";
import { normalizeHostingSlug } from "./slug.js";
import { HostingError, type HostingRelease, type HostingSite } from "./types.js";

/**
 * Действия агента с публикацией сайта на платформе: опубликовать релиз, выбрать имя сайта,
 * подключить свой домен и проверить DNS. Здесь та же логика, что у панели и маршрутов
 * `/api/projects/:id/hosting*`: агент не получает отдельных обходных путей и не может
 * опубликовать то, что панель опубликовать не даёт.
 */

const DEFAULT_WAIT_MS = 90_000;
const MAX_WAIT_MS = 180_000;
const POLL_MS = 1_000;
const BUILD_LOG_TAIL = 4_000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Запуск остановлен"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Запуск остановлен"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function ownedProject(projectId: string, userId: string) {
  const project = await getProject(projectId);
  if (!project || project.userId !== userId) {
    throw new HostingError("PROJECT_NOT_FOUND", "Проект не найден", 404);
  }
  return project;
}

function normalizeSlugOrThrow(slug: string, publicDomain: string): string {
  try {
    return normalizeHostingSlug(slug, publicDomain);
  } catch (error) {
    throw new HostingError("INVALID_SLUG", error instanceof Error ? error.message : String(error), 400);
  }
}

async function assertPublishable(project: Awaited<ReturnType<typeof ownedProject>>, userId: string, config: ReturnType<typeof hostingConfig>, siteNode: string) {
  if (!config.enabled) {
    throw new HostingError("HOSTING_DISABLED", "Публикация сайтов на платформе сейчас выключена", 503);
  }
  if (siteNode !== config.nodeId && !config.sharedStorage) {
    throw new HostingError(
      "PROJECT_REMOTE",
      "Проект закреплён за другим узлом; публикация с этого запуска недоступна. Попробуйте открыть проект заново или обратиться в поддержку.",
      503,
    );
  }
  const plan = await accountPlanFor(userId);
  const inspection = await inspectHostingProject(project);
  const view = hostingProjectView(inspection, plan);
  if (!view.canPublish) {
    throw new HostingError("PROJECT_NOT_STATIC", view.reason || "Проект пока нельзя опубликовать на платформе", 422);
  }
  return { plan, view };
}

/** Меняет адрес существующего сайта: та же блокировка, каталог и история адресов, что у панели. */
async function renameSiteSlugSafely(site: HostingSite, desired: string, config: ReturnType<typeof hostingConfig>): Promise<HostingSite> {
  if (site.slug === desired) return site;
  if (site.nodeId && site.nodeId !== config.nodeId && !config.sharedStorage) {
    throw new HostingError("PROJECT_REMOTE", "Сайт закреплён за другим узлом; измените адрес через узел сайта", 503);
  }
  return renameWithinAddressLimit({
    userId: site.userId,
    site,
    desiredSlug: desired,
    run: () => withSiteLock(site.id, async () => {
      const current = await getSite(site.id);
      if (!current || current.status === "deleted") throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
      if (current.slug !== site.slug) throw new HostingError("SLUG_TAKEN", "Адрес уже изменился, попробуйте ещё раз", 409);
      if (current.publishingReleaseId) {
        throw new HostingError("SITE_BUSY", "Дождитесь окончания текущей публикации, затем повторите смену адреса", 409);
      }
      let moved = false;
      try {
        moved = await renameSiteDirectory(current.slug, desired, config.sitesDir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          throw new HostingError("SLUG_TAKEN", "Этот адрес сайта уже занят", 409);
        }
        throw new HostingError("PUBLISH_FAILED", "Не удалось переименовать каталог сайта", 500);
      }
      try {
        return await renameSiteSlug({ siteId: current.id, expectedSlug: current.slug, slug: desired });
      } catch (error) {
        if (moved) {
          await renameSiteDirectory(desired, current.slug, config.sitesDir).catch(() => undefined);
        }
        throw error;
      }
    }),
  });
}

export type PublishProjectInput = {
  projectId: string;
  userId: string;
  /** Имя сайта от пользователя: адрес получится `<slug>.<домен публикации>`. */
  slug?: string;
  waitMs?: number;
  signal?: AbortSignal;
};

/** Публикует проект на платформе: создаёт сайт, при необходимости задаёт имя и ждёт сборку релиза. */
export async function publishProjectSite(input: PublishProjectInput) {
  const config = hostingConfig();
  const project = await ownedProject(input.projectId, input.userId);
  const siteNode = project.node || config.nodeId;
  const existing = await getSiteByProject(input.projectId);
  let site: HostingSite;

  if (existing && existing.status !== "deleted") {
    if (existing.status === "suspended") {
      throw new HostingError("SITE_SUSPENDED", "Сайт приостановлен администратором: публикация недоступна", 409);
    }
    await assertPublishable(project, input.userId, config, siteNode);
    site = existing;
    if (input.slug) {
      const desired = normalizeSlugOrThrow(input.slug, config.publicDomain);
      site = await renameSiteSlugSafely(existing, desired, config);
      if (site.slug !== existing.slug) {
        await refreshSeoOverlay(site).catch(() => undefined);
        requestCustomDomainCaddyRefresh("agent changed site slug");
      }
    }
  } else {
    const { plan } = await assertPublishable(project, input.userId, config, siteNode);
    await assertHostingSiteSlot(input.userId, plan);
    await assertGlobalSiteLimit(config);
    const desired = input.slug ? normalizeSlugOrThrow(input.slug, config.publicDomain) : undefined;
    site = await createSite({ projectId: input.projectId, userId: input.userId, nodeId: siteNode, slug: desired });
  }

  const started = await startPublish(site.id, input.userId);
  const releaseId = started.release.id;
  const waitMs = Math.max(0, Math.min(MAX_WAIT_MS, Math.round(input.waitMs ?? DEFAULT_WAIT_MS)));
  const deadline = Date.now() + waitMs;
  let release: HostingRelease = started.release;
  let currentSite: HostingSite | null = started.site;

  while (release.status === "building" && Date.now() < deadline) {
    await sleep(POLL_MS, input.signal);
    const fresh = await getRelease(releaseId);
    if (fresh) release = fresh;
    currentSite = await getSite(site.id);
    if (currentSite && currentSite.activeReleaseId === releaseId) break;
  }

  // После `ready` убеждаемся, что активным стал именно этот релиз.
  if (release.status === "ready" && currentSite?.activeReleaseId !== releaseId) {
    currentSite = await getSite(site.id);
  }
  const live = release.status === "ready" && currentSite?.activeReleaseId === releaseId && currentSite?.status === "live";
  const url = live && currentSite ? hostingSiteUrl(currentSite.slug, config.publicDomain) : null;
  const buildLogTail = release.buildLog ? release.buildLog.slice(-BUILD_LOG_TAIL) : "";

  return {
    ok: live,
    live,
    building: release.status === "building",
    slug: site.slug,
    url,
    site: currentSite
      ? {
          slug: currentSite.slug,
          status: currentSite.status,
          url: currentSite.status === "live" && currentSite.activeReleaseId ? hostingSiteUrl(currentSite.slug, config.publicDomain) : null,
          activeReleaseId: currentSite.activeReleaseId,
        }
      : null,
    release: {
      id: release.id,
      status: release.status,
      kind: release.kind,
      bytes: release.bytes,
      files: release.files,
      createdAt: release.createdAt,
      readyAt: release.readyAt,
      ...(release.error ? { error: release.error } : {}),
    },
    ...(buildLogTail ? { buildLogTail } : {}),
    ...(live
      ? {
          note:
            "Сайт опубликован и доступен по адресу " + url + ". Сообщите пользователю этот адрес и что сайт уже в сети. " +
            "Следующие правки проекта попадут в сеть только после повторного hosting.publish.",
        }
      : release.status === "failed"
        ? {
            hint:
              "Сборка релиза не удалась: предыдущий релиз (если он был) продолжает работать. " +
              "Прочитайте error и buildLogTail, исправьте проект и вызовите hosting.publish снова. " +
              "Не говорите пользователю, что сайт опубликован.",
          }
        : {
            hint:
              "Релиз ещё собирается. Подождите и вызовите hosting.status, чтобы узнать результат; " +
              "не называйте сайт опубликованным, пока статус релиза не станет ready.",
          }),
  };
}

/** Снимок публикации проекта для агента: сайт, релизы, домены и ограничения тарифа. */
export async function hostingSnapshot(input: { projectId: string; userId: string }) {
  const project = await ownedProject(input.projectId, input.userId);
  const config = hostingConfig();
  const plan: PlanId = await accountPlanFor(input.userId);
  const rawSite = await getSiteByProject(input.projectId);
  const site = rawSite && rawSite.status !== "deleted" ? rawSite : null;
  const inspected = await inspectHostingProject(project).catch(() => unknownHostingProject());
  const projectView: HostingProjectView = hostingProjectView(inspected, plan);
  const domainsEnabled = customDomainsEnabled();
  const releases = site ? (await listReleases(site.id, 5)).map(releaseView) : [];
  const domains = site ? (await domainsForSite(site.id)).map(publicCustomDomain) : [];

  return {
    hostingEnabled: config.enabled,
    plan,
    project: {
      kind: projectView.kind,
      label: projectView.label,
      functions: projectView.functions,
      jobs: projectView.jobs,
      canPublish: projectView.canPublish,
      reason: projectView.reason,
    },
    site: site
      ? {
          slug: site.slug,
          status: site.status,
          url: site.status === "live" && site.activeReleaseId ? hostingSiteUrl(site.slug, config.publicDomain) : null,
          activeReleaseId: site.activeReleaseId,
          publishingReleaseId: site.publishingReleaseId,
          lastError: site.lastError,
          publishedAt: site.publishedAt,
          unpublishedAt: site.unpublishedAt,
        }
      : null,
    releases,
    customDomains: {
      enabled: domainsEnabled,
      limit: domainsEnabled ? customDomainLimitFor(plan) : 0,
      ip: domainsEnabled ? customDomainIp() : null,
      target: domainsEnabled ? customDomainTarget() : null,
      connected: domains,
    },
    note:
      "Снимок текущего состояния проекта. URL есть только у опубликованного сайта (status live и активный релиз). " +
      "Не показывайте пользователю технические идентификаторы релизов, если он их не спрашивал.",
  };
}

function releaseView(release: HostingRelease) {
  return {
    id: release.id,
    status: release.status,
    kind: release.kind,
    bytes: release.bytes,
    files: release.files,
    createdAt: release.createdAt,
    readyAt: release.readyAt,
    ...(release.error ? { error: release.error } : {}),
  };
}

export type ConnectProjectDomainInput = {
  projectId: string;
  userId: string;
  hostname: string;
  includeWww?: boolean;
};

/** Подключает свой домен к опубликованному сайту и возвращает точные DNS-записи для регистратора. */
export async function connectProjectDomain(input: ConnectProjectDomainInput) {
  const site = await siteForDomainWork(input.projectId, input.userId);
  const domains = await createCustomDomains(site, input.userId, {
    hostname: input.hostname,
    includeWww: input.includeWww !== false,
  });
  requestCustomDomainCaddyRefresh("agent added custom domain");
  const view = domains.map(publicCustomDomain);
  const records = view.flatMap(domain =>
    domain.dns.map(record => ({
      hostname: domain.hostname,
      type: record.type,
      name: record.relativeName,
      fullName: record.name,
      value: record.value,
      purpose: record.purpose,
    })),
  );
  return {
    ok: true,
    domains: view,
    records,
    target: customDomainTarget(),
    ip: customDomainIp(),
    note:
      "Домен добавлен, но ещё не подтверждён. Передайте пользователю все записи records без изменений (тип, имя, значение) и попросите добавить их в DNS-панели регистратора. " +
      "Поле name — имя относительно зоны (@, www, _nestdev-verify): reg.ru, Timeweb и подобные панели сами дописывают домен; если панель просит полное имя, используйте fullName. " +
      "После того как пользователь добавит записи, вызовите hosting.domain.check. DNS может обновиться не сразу.",
  };
}

async function siteForDomainWork(projectId: string, userId: string): Promise<HostingSite> {
  await ownedProject(projectId, userId);
  if (!customDomainsEnabled()) {
    throw new HostingError("CUSTOM_DOMAINS_DISABLED", "Подключение своих доменов временно выключено", 503);
  }
  const site = await getSiteByProject(projectId);
  if (!site || site.status === "deleted") {
    throw new HostingError("SITE_NOT_FOUND", "Сначала опубликуйте сайт через hosting.publish, затем подключайте свой домен", 409);
  }
  if (site.status === "suspended") {
    throw new HostingError("SITE_SUSPENDED", "Сайт приостановлен администратором", 409);
  }
  if (site.status !== "live" || !site.activeReleaseId) {
    throw new HostingError("DOMAIN_NOT_READY", "Сайт ещё не опубликован: сначала опубликуйте его через hosting.publish", 409);
  }
  return site;
}

/** Находит домен (а не отдельное имя www) по id или hostname; без них — единственный подключённый домен. */
export function pickDomainForCheck<T extends { id: string; groupId: string; hostname: string; displayHostname?: string }>(
  domains: readonly T[],
  input: { domainId?: string; hostname?: string },
): T {
  if (input.domainId) {
    const byId = domains.find(domain => domain.id === input.domainId);
    if (!byId) throw new HostingError("DOMAIN_NOT_FOUND", "Домен не найден среди подключённых к сайту", 404);
    return byId;
  }
  if (input.hostname) {
    const rawHostname = input.hostname.trim();
    const wanted = normalizeHostnameLookup(rawHostname) ?? rawHostname.toLowerCase().replace(/\.$/, "");
    const byHost = domains.find(
      domain => domain.hostname === wanted || domain.displayHostname?.toLowerCase() === rawHostname.toLowerCase(),
    );
    if (!byHost) throw new HostingError("DOMAIN_NOT_FOUND", "Домен " + rawHostname + " не найден среди подключённых к сайту", 404);
    return byHost;
  }
  const groups = new Map<string, T[]>();
  for (const domain of domains) groups.set(domain.groupId, [...(groups.get(domain.groupId) ?? []), domain]);
  if (groups.size === 0) throw new HostingError("DOMAIN_NOT_FOUND", "К сайту ещё не подключён свой домен: сначала вызовите hosting.domain.add", 404);
  if (groups.size > 1) {
    const list = domains.map(domain => domain.hostname).join(", ");
    throw new HostingError("DOMAIN_NOT_FOUND", "К сайту подключено несколько доменов (" + list + "): укажите hostname или domainId", 409);
  }
  const group = [...groups.values()][0] ?? [];
  return group[0] as T;
}

export type CheckProjectDomainInput = {
  projectId: string;
  userId: string;
  domainId?: string;
  hostname?: string;
  makeCanonical?: boolean;
  resolver?: DnsResolver;
  /** В тестах фоновую TLS-пробу не запускаем: она ходит в сеть. */
  scheduleActivation?: boolean;
};

/** Проверяет DNS подключённого домена, делает его основным и запускает выпуск HTTPS. */
export async function checkProjectDomain(input: CheckProjectDomainInput) {
  const site = await siteForDomainWork(input.projectId, input.userId);
  const domains = await domainsForSite(site.id);
  const target = pickDomainForCheck(domains, { domainId: input.domainId, hostname: input.hostname });
  const result = await verifyDomainGroup(site.id, target.id, input.resolver);
  const allAllowed = result.checks.length > 0 && result.checks.every(check => check.txt.allowed && check.traffic.allowed && check.caa.allowed);
  let canonical = !!target.isCanonical;
  let updated = result.domains;
  if (allAllowed) {
    if (input.makeCanonical !== false) {
      updated = await setCanonicalForSite(site.id, target.id);
      canonical = true;
    }
    await refreshSeoOverlay(site).catch(() => undefined);
    requestCustomDomainCaddyRefresh("agent checked custom domain");
    if (input.scheduleActivation !== false && !input.resolver) {
      const timer = setTimeout(() => requestCustomDomainActivation("agent domain checked"), 1_500);
      timer.unref();
    }
  }
  const view = updated.map(publicCustomDomain);
  const checks = result.checks;
  return {
    ok: allAllowed,
    allAllowed,
    checks,
    domains: view,
    canonical,
    ...(allAllowed
      ? {
          note:
            "DNS-записи найдены, домен подтверждён" + (canonical ? " и выбран основным" : "") + ". " +
            "HTTPS-сертификат выпускается автоматически, обычно за 1–2 минуты. " +
            "Вызовите hosting.domain.check или hosting.status ещё раз через минуту: статус active и certificateStatus active означают, что сайт открывается по https://<домен>. " +
            "Не говорите пользователю, что HTTPS уже работает, пока статус не active.",
        }
      : {
          hint:
            "Проверка DNS не прошла: смотрите checks — там точная причина по каждому имени (TXT-подтверждение, A/CNAME-запись на сайт, CAA). " +
            "Попросите пользователя исправить указанные записи в DNS-панели; DNS может обновляться до нескольких часов. " +
            "Затем снова вызовите hosting.domain.check.",
        }),
  };
}
