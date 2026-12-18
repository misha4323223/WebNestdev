import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { getTable, initializeStorage, isPostgresEnabled, ydbQuery } from "../storage/ydb.js";
import type { YdbQueryTag } from "../storage/pg.js";
import { deleteDomainGroupsForSite, transferDomainOwners } from "./domain-store.js";
import { isHostingSlug } from "./slug.js";
import {
  HostingBusyError,
  HostingError,
  type ActivateReleaseInput,
  type BeginPublishInput,
  type CreateSiteInput,
  type FailPublishInput,
  type FinishPublishInput,
  type HostingRelease,
  type HostingResolvedMode,
  type HostingRoutingMode,
  type HostingSite,
  type ReleaseStatus,
  type SiteStatus,
} from "./types.js";

/**
 * Хранилище сайтов и релизов.
 *
 * В PostgreSQL все решения о публикации принимаются внутри транзакции с `SELECT ... FOR UPDATE`
 * и частичным уникальным индексом `building` на сайт. Это работает и при нескольких репликах
 * API: in-memory lock здесь был бы ложной защитой. JSON-режим оставлен для локальной разработки
 * и тестов; он сериализуется внутри процесса и не предназначен для нескольких ВМ.
 */

export type SiteRow = {
  id: string;
  user_id: string;
  project_id: string;
  slug: string;
  status: string;
  active_release_id: string | null;
  publishing_release_id: string | null;
  node_id: string;
  last_error: string;
  suspend_reason: string;
  routing_mode?: string | null;
  effective_routing_mode?: string | null;
  seo_audit_json?: string | null;
  seo_audit_at?: string | null;
  created_at: string;
  updated_at: string;
  published_at: string | null;
  unpublished_at: string | null;
  suspended_at: string | null;
};

export type ReleaseRow = {
  id: string;
  site_id: string;
  user_id: string;
  status: string;
  kind: string;
  bytes: number | string | bigint;
  stored_bytes: number | string | bigint;
  files: number | string | bigint;
  sha256: string;
  manifest_json: string;
  storage_key: string;
  manifest_key: string;
  error: string;
  build_log: string;
  route_manifest_json?: string | null;
  routing_mode?: string | null;
  node_id: string;
  created_at: string;
  ready_at: string | null;
  activated_at: string | null;
  deleted_at: string | null;
};

export type SiteFilters = {
  status?: SiteStatus;
  userId?: string;
  limit?: number;
};

export type HostingSummary = {
  sites: number;
  live: number;
  releases: number;
  bytes: number;
  failures24h: number;
  lastPublishAt: string | null;
};

/** Компактный срез для `/api/health`: без обхода всех сайтов и их релизов. */
export type HostingHealth = Omit<HostingSummary, "sites"> & { sites: number };

function toNumber(value: number | string | bigint | null | undefined) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeRoutingMode(value: string | null | undefined): HostingRoutingMode {
  // Старые записи до SEO-этапа всегда отдавались через SPA-fallback. Не превращаем
  // их в auto молча: auto при следующей публикации мог бы выбрать static и сломать
  // работающее клиентское приложение с файлом 404.html.
  return value === "auto" || value === "static" || value === "hybrid" ? value : "spa";
}

function normalizeResolvedMode(value: string | null | undefined, fallback: "static" | "spa" | "hybrid" | ""): HostingResolvedMode | "" {
  return value === "static" || value === "spa" || value === "hybrid" ? value : fallback;
}

export function siteFromRow(row: SiteRow): HostingSite {
  return {
    id: row.id,
    userId: row.user_id,
    projectId: row.project_id,
    slug: row.slug,
    status: row.status as SiteStatus,
    activeReleaseId: row.active_release_id,
    publishingReleaseId: row.publishing_release_id,
    nodeId: row.node_id,
    lastError: row.last_error ?? "",
    suspendReason: row.suspend_reason ?? "",
    routingMode: normalizeRoutingMode(row.routing_mode),
    // Старые записи до SEO-этапа отдавались через SPA-fallback; не меняем это молча.
    effectiveRoutingMode: normalizeResolvedMode(row.effective_routing_mode, "spa") as HostingResolvedMode,
    seoAuditJson: row.seo_audit_json ?? "",
    seoAuditAt: row.seo_audit_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishedAt: row.published_at,
    unpublishedAt: row.unpublished_at,
    suspendedAt: row.suspended_at,
  };
}

export function releaseFromRow(row: ReleaseRow): HostingRelease {
  return {
    id: row.id,
    siteId: row.site_id,
    userId: row.user_id,
    status: row.status as ReleaseStatus,
    kind: (row.kind as HostingRelease["kind"]) ?? "",
    bytes: toNumber(row.bytes),
    storedBytes: toNumber(row.stored_bytes),
    files: toNumber(row.files),
    sha256: row.sha256 ?? "",
    manifestJson: row.manifest_json ?? "",
    storageKey: row.storage_key ?? "",
    manifestKey: row.manifest_key ?? "",
    error: row.error ?? "",
    buildLog: row.build_log ?? "",
    routeManifestJson: row.route_manifest_json ?? "",
    routingMode: normalizeResolvedMode(row.routing_mode, "") as HostingResolvedMode | "",
    nodeId: row.node_id ?? "",
    createdAt: row.created_at,
    readyAt: row.ready_at,
    activatedAt: row.activated_at,
    deletedAt: row.deleted_at,
  };
}

function normalizeLimit(value: number | undefined, fallback: number, max: number) {
  if (!Number.isFinite(value) || !value || value <= 0) return fallback;
  return Math.max(1, Math.min(max, Math.floor(value)));
}

// ─── JSON fallback ────────────────────────────────────────────────────────────

type JsonState = {
  version: 1;
  sites: HostingSite[];
  releases: HostingRelease[];
  /** Старые адреса после переименования: их нельзя занять другому сайту. */
  retiredSlugs: Array<{ slug: string; siteId: string }>;
};

function normalizeJsonSite(site: HostingSite): HostingSite {
  return {
    ...site,
    routingMode: normalizeRoutingMode(site.routingMode),
    effectiveRoutingMode: normalizeResolvedMode(site.effectiveRoutingMode, "spa") as HostingResolvedMode,
    seoAuditJson: site.seoAuditJson ?? "",
    seoAuditAt: site.seoAuditAt ?? null,
  };
}

function normalizeJsonRelease(release: HostingRelease): HostingRelease {
  return {
    ...release,
    routeManifestJson: release.routeManifestJson ?? "",
    routingMode: normalizeResolvedMode(release.routingMode, "") as HostingResolvedMode | "",
  };
}

const jsonQueues = new Map<string, Promise<unknown>>();

function jsonFile() {
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), "hosting", "state.json");
}

function withJsonLock<T>(action: () => Promise<T>): Promise<T> {
  const file = jsonFile();
  const previous = jsonQueues.get(file) ?? Promise.resolve();
  const next = previous.then(action, action);
  jsonQueues.set(file, next.then(() => undefined, () => undefined));
  return next;
}

async function readJsonState(): Promise<JsonState> {
  try {
    const parsed = JSON.parse(await readFile(jsonFile(), "utf8")) as Partial<JsonState>;
    if (parsed.version !== 1 || !Array.isArray(parsed.sites) || !Array.isArray(parsed.releases)) {
      throw new Error("Повреждённое JSON-хранилище публикации");
    }
    const retiredSlugs = Array.isArray(parsed.retiredSlugs)
      ? parsed.retiredSlugs.filter(item => item && typeof item.slug === "string" && typeof item.siteId === "string")
      : [];
    return {
      version: 1,
      sites: parsed.sites.map(site => normalizeJsonSite(site)),
      releases: parsed.releases.map(release => normalizeJsonRelease(release)),
      retiredSlugs,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, sites: [], releases: [], retiredSlugs: [] };
    throw error;
  }
}

async function writeJsonState(state: JsonState) {
  const file = jsonFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, JSON.stringify(state), { encoding: "utf8", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

function requireSite(state: JsonState, siteId: string) {
  const site = state.sites.find(item => item.id === siteId);
  if (!site) throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
  return site;
}

function requireRelease(state: JsonState, releaseId: string) {
  const release = state.releases.find(item => item.id === releaseId);
  if (!release) throw new HostingError("RELEASE_NOT_FOUND", "Релиз не найден", 404);
  return release;
}

// ─── PostgreSQL ───────────────────────────────────────────────────────────────

function sqlTable(name: string) {
  return ydbQuery().identifier(getTable(name));
}

async function pgSiteById(id: string): Promise<HostingSite | null> {
  await initializeStorage();
  const table = sqlTable("sites");
  const [rows] = await ydbQuery()<SiteRow[]>`
    SELECT id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
           last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at
      FROM ${table}
     WHERE id = ${id}
     LIMIT 1`;
  return rows[0] ? siteFromRow(rows[0]) : null;
}

async function pgSiteByProject(projectId: string): Promise<HostingSite | null> {
  await initializeStorage();
  const table = sqlTable("sites");
  const [rows] = await ydbQuery()<SiteRow[]>`
    SELECT id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
           last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at
      FROM ${table}
     WHERE project_id = ${projectId}
     LIMIT 1`;
  return rows[0] ? siteFromRow(rows[0]) : null;
}

async function pgSiteBySlug(slug: string): Promise<HostingSite | null> {
  await initializeStorage();
  const table = sqlTable("sites");
  const [rows] = await ydbQuery()<SiteRow[]>`
    SELECT id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
           last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at
      FROM ${table}
     WHERE slug = ${slug}
     LIMIT 1`;
  return rows[0] ? siteFromRow(rows[0]) : null;
}

/**
 * Старый адрес резервируется после переименования. `siteId` исключается только при
 * переименовании этого же сайта: вернуть своё прежнее имя можно, забрать чужое — нет.
 */
async function pgRetiredSlug(slug: string, siteId?: string): Promise<boolean> {
  await initializeStorage();
  const table = sqlTable("hosting_slug_history");
  const [rows] = siteId
    ? await ydbQuery()<Array<{ slug: string }>>`
        SELECT slug FROM ${table} WHERE slug = ${slug} AND site_id <> ${siteId} LIMIT 1`
    : await ydbQuery()<Array<{ slug: string }>>`
        SELECT slug FROM ${table} WHERE slug = ${slug} LIMIT 1`;
  return Boolean(rows[0]);
}

async function pgRememberRetiredSlug(slug: string, siteId: string, now: string, tx?: YdbQueryTag) {
  const table = sqlTable("hosting_slug_history");
  const sql = tx ?? ydbQuery();
  await sql`
    INSERT INTO ${table} (slug, site_id, retired_at)
    VALUES (${slug}, ${siteId}, ${now})
    ON CONFLICT (slug) DO NOTHING`;
}

function isUniqueViolation(error: unknown) {
  return String((error as { code?: string } | null)?.code ?? "").includes("23505");
}

function slugTaken(message = "Этот адрес уже занят") {
  return new HostingError("SLUG_TAKEN", message, 409);
}

async function pgRelease(id: string): Promise<HostingRelease | null> {
  await initializeStorage();
  const table = sqlTable("site_releases");
  const [rows] = await ydbQuery()<ReleaseRow[]>`
    SELECT id,site_id,user_id,status,kind,bytes,stored_bytes,files,sha256,manifest_json,
           storage_key,manifest_key,error,build_log,route_manifest_json,routing_mode,node_id,created_at,ready_at,activated_at,deleted_at
      FROM ${table}
     WHERE id = ${id}
     LIMIT 1`;
  return rows[0] ? releaseFromRow(rows[0]) : null;
}

async function pgReleases(siteId: string, limit = 20): Promise<HostingRelease[]> {
  await initializeStorage();
  const table = sqlTable("site_releases");
  const [rows] = await ydbQuery()<ReleaseRow[]>`
    SELECT id,site_id,user_id,status,kind,bytes,stored_bytes,files,sha256,manifest_json,
           storage_key,manifest_key,error,build_log,route_manifest_json,routing_mode,node_id,created_at,ready_at,activated_at,deleted_at
      FROM ${table}
     WHERE site_id = ${siteId}
     ORDER BY created_at DESC
     LIMIT ${limit}`;
  return rows.map(releaseFromRow);
}

// ─── Public API ───────────────────────────────────────────────────────────────

/** Меняет SEO-настройки без публикации: Caddy берёт режим из базы, файлы не трогаются. */
export async function updateSeoSettings(input: {
  siteId: string;
  userId: string;
  routingMode: HostingRoutingMode;
  effectiveRoutingMode: HostingResolvedMode;
}): Promise<HostingSite | null> {
  const now = new Date().toISOString();
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("sites");
    const [rows] = await ydbQuery()<SiteRow[]>`
      UPDATE ${table}
         SET routing_mode = ${input.routingMode}, effective_routing_mode = ${input.effectiveRoutingMode}, updated_at = ${now}
       WHERE id = ${input.siteId} AND user_id = ${input.userId}
       RETURNING id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                 last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at`;
    return rows[0] ? siteFromRow(rows[0]) : null;
  }
  return withJsonLock(async () => {
    const state = await readJsonState();
    const site = state.sites.find(item => item.id === input.siteId && item.userId === input.userId);
    if (!site) return null;
    site.routingMode = input.routingMode;
    site.effectiveRoutingMode = input.effectiveRoutingMode;
    site.updatedAt = now;
    await writeJsonState(state);
    return { ...site };
  });
}

/** Аудит не влияет на отдачу сайта, поэтому сохраняется отдельно от режима. */
export async function saveSeoAudit(input: {
  siteId: string;
  userId: string;
  auditJson: string;
}): Promise<HostingSite | null> {
  const now = new Date().toISOString();
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("sites");
    const [rows] = await ydbQuery()<SiteRow[]>`
      UPDATE ${table}
         SET seo_audit_json = ${input.auditJson}, seo_audit_at = ${now}, updated_at = ${now}
       WHERE id = ${input.siteId} AND user_id = ${input.userId}
       RETURNING id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                 last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at`;
    return rows[0] ? siteFromRow(rows[0]) : null;
  }
  return withJsonLock(async () => {
    const state = await readJsonState();
    const site = state.sites.find(item => item.id === input.siteId && item.userId === input.userId);
    if (!site) return null;
    site.seoAuditJson = input.auditJson;
    site.seoAuditAt = now;
    site.updatedAt = now;
    await writeJsonState(state);
    return { ...site };
  });
}

export async function getSite(id: string): Promise<HostingSite | null> {
  if (isPostgresEnabled()) return pgSiteById(id);
  return withJsonLock(async () => (await readJsonState()).sites.find(site => site.id === id) ?? null);
}

export async function getSiteByProject(projectId: string): Promise<HostingSite | null> {
  if (isPostgresEnabled()) return pgSiteByProject(projectId);
  return withJsonLock(async () => (await readJsonState()).sites.find(site => site.projectId === projectId) ?? null);
}

export async function getSiteBySlug(slug: string): Promise<HostingSite | null> {
  if (isPostgresEnabled()) return pgSiteBySlug(slug);
  return withJsonLock(async () => (await readJsonState()).sites.find(site => site.slug === slug) ?? null);
}

export async function getRelease(id: string): Promise<HostingRelease | null> {
  if (isPostgresEnabled()) return pgRelease(id);
  return withJsonLock(async () => (await readJsonState()).releases.find(release => release.id === id) ?? null);
}

/**
 * Сайты, которые Caddy может отдавать по custom domain. Отдельный запрос без LIMIT 1000:
 * обычный `listSites` — панельный и не должен молча терять маршруты после тысячи сайтов.
 */
export async function listSitesForRouting(): Promise<HostingSite[]> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("sites");
    const [rows] = await ydbQuery()<SiteRow[]>`
      SELECT id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
             last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at
        FROM ${table}
       WHERE status = 'live' AND active_release_id IS NOT NULL
       ORDER BY slug ASC`;
    return rows.map(siteFromRow);
  }
  return withJsonLock(async () => (await readJsonState()).sites
    .filter(site => site.status === "live" && Boolean(site.activeReleaseId))
    .sort((left, right) => left.slug.localeCompare(right.slug)));
}

export async function listReleases(siteId: string, limit = 20): Promise<HostingRelease[]> {
  if (isPostgresEnabled()) return pgReleases(siteId, limit);
  return withJsonLock(async () => (await readJsonState()).releases
    .filter(release => release.siteId === siteId)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, normalizeLimit(limit, 20, 100)));
}

export async function listSites(filters: SiteFilters = {}): Promise<HostingSite[]> {
  const limit = normalizeLimit(filters.limit, 100, 1_000);
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("sites");
    const [rows] = filters.status
      ? filters.userId
        ? await ydbQuery()<SiteRow[]>`
            SELECT id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                   last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at
              FROM ${table}
             WHERE status = ${filters.status} AND user_id = ${filters.userId}
             ORDER BY updated_at DESC LIMIT ${limit}`
        : await ydbQuery()<SiteRow[]>`
            SELECT id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                   last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at
              FROM ${table}
             WHERE status = ${filters.status}
             ORDER BY updated_at DESC LIMIT ${limit}`
      : filters.userId
        ? await ydbQuery()<SiteRow[]>`
            SELECT id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                   last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at
              FROM ${table}
             WHERE user_id = ${filters.userId}
             ORDER BY updated_at DESC LIMIT ${limit}`
        : await ydbQuery()<SiteRow[]>`
            SELECT id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                   last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at
              FROM ${table}
             ORDER BY updated_at DESC LIMIT ${limit}`;
    return rows.map(siteFromRow);
  }
  return withJsonLock(async () => (await readJsonState()).sites
    .filter(site => (!filters.status || site.status === filters.status) && (!filters.userId || site.userId === filters.userId))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, limit));
}

/**
 * Сколько сайтов аккаунт держит сейчас. Удалённые сайты не считаются: tombstone нужен для
 * аудита и не должен занимать место на тарифе.
 */
export async function countSitesForUser(userId: string): Promise<number> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("sites");
    const [rows] = await ydbQuery()<Array<{ count: number | string | bigint }>>`
      SELECT count(*) AS count FROM ${table}
       WHERE user_id = ${userId} AND status <> 'deleted'`;
    return toNumber(rows[0]?.count);
  }
  return withJsonLock(async () => (await readJsonState()).sites
    .filter(site => site.userId === userId && site.status !== "deleted")
    .length);
}

/**
 * Передаёт владение сайтами и их релизами другому аккаунту. Адрес сайта, релизы и файлы
 * остаются прежними — меняется только `user_id`, иначе перенос проектов ломал бы публикацию.
 *
 * `tx` передаётся из общей транзакции переноса: смена владельца проекта и его сайта должна
 * быть видна другой реплике одновременно. Возвращает счётчики для аудита/ответа.
 */
export async function transferSiteOwners(
  projectIds: string[],
  fromUserId: string,
  toUserId: string,
  tx?: YdbQueryTag,
): Promise<{ sites: number; releases: number; domains: number }> {
  if (!projectIds.length) return { sites: 0, releases: 0, domains: 0 };
  if (isPostgresEnabled()) {
    const sql = tx ?? ydbQuery();
    const sites = sql.identifier(getTable("sites"));
    const releases = sql.identifier(getTable("site_releases"));
    const [siteRows] = await sql<Array<{ id: string }>>`
      UPDATE ${sites}
         SET user_id = ${toUserId}
       WHERE user_id = ${fromUserId} AND project_id = ANY(${projectIds})
       RETURNING id`;
    const [releaseRows] = await sql<Array<{ id: string }>>`
      UPDATE ${releases}
         SET user_id = ${toUserId}
       WHERE user_id = ${fromUserId}
         AND site_id IN (SELECT id FROM ${sites} WHERE project_id = ANY(${projectIds}))
       RETURNING id`;
    const domains = await transferDomainOwners(siteRows.map(row => row.id), fromUserId, toUserId, tx);
    return { sites: siteRows.length, releases: releaseRows.length, domains };
  }
  const ids = new Set(projectIds);
  return withJsonLock(async () => {
    const state = await readJsonState();
    const siteIds = new Set(
      state.sites.filter(site => site.userId === fromUserId && ids.has(site.projectId)).map(site => site.id),
    );
    let sites = 0;
    let releases = 0;
    for (const site of state.sites) {
      if (siteIds.has(site.id) && site.userId === fromUserId) {
        site.userId = toUserId;
        sites++;
      }
    }
    for (const release of state.releases) {
      if (release.userId === fromUserId && siteIds.has(release.siteId)) {
        release.userId = toUserId;
        releases++;
      }
    }
    if (sites || releases) await writeJsonState(state);
    const domains = await transferDomainOwners([...siteIds], fromUserId, toUserId);
    return { sites, releases, domains };
  });
}

/**
 * Создаёт сайт или возвращает уже существующий. Удалённый сайт можно создать заново: строка
 * остаётся tombstone'ом для аудита, но получает новый slug и чистое состояние. Старый адрес
 * при этом не воскресает.
 */
export async function createSite(input: CreateSiteInput): Promise<HostingSite> {
  const { newHostingSlug } = await import("./slug.js");
  const now = new Date().toISOString();
  if (input.slug !== undefined && !isHostingSlug(input.slug)) {
    throw new HostingError("INVALID_SLUG", "Некорректный адрес сайта", 400);
  }
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("sites");
    const existing = await pgSiteByProject(input.projectId);
    if (existing && existing.status !== "deleted") return existing;
    if (existing?.status === "deleted") {
      // Tombstone остаётся строкой для аудита, но новый сайт получает новый slug и чистый
      // `current`. Старый адрес после этого не воскресает и попадает в историю.
      const slug = input.slug ?? await pickGeneratedSlug(existing.slug);
      if (slug === existing.slug) throw slugTaken("Этот адрес уже использовался этим сайтом");
      if (input.slug && await pgRetiredSlug(slug)) throw slugTaken();
      let output: HostingSite | null = null;
      try {
        await ydbQuery().transaction({}, async tx => {
          const [rows] = await tx<SiteRow[]>`
            UPDATE ${table}
               SET slug = ${slug}, status = 'draft', active_release_id = NULL, publishing_release_id = NULL,
                   node_id = ${input.nodeId}, last_error = '', suspend_reason = '', updated_at = ${now},
                   published_at = NULL, unpublished_at = NULL, suspended_at = NULL
             WHERE id = ${existing.id}
             RETURNING id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                       last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at`;
          if (!rows[0]) throw new HostingError("PUBLISH_FAILED", "Не удалось пересоздать сайт");
          await pgRememberRetiredSlug(existing.slug, existing.id, now, tx);
          output = siteFromRow(rows[0]);
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw slugTaken();
        throw error;
      }
      if (output) return output;
      throw new HostingError("PUBLISH_FAILED", "Не удалось пересоздать сайт");
    }
    let lastError: unknown = null;
    const attempts = input.slug ? 1 : 5;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const slug = input.slug ?? newHostingSlug();
      if (await pgRetiredSlug(slug)) {
        if (input.slug) throw slugTaken();
        continue;
      }
      try {
        const [rows] = await ydbQuery()<SiteRow[]>`
          INSERT INTO ${table}
            (id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
             last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at)
          VALUES (${existing?.id ?? randomUUID()},${input.userId},${input.projectId},${slug},'draft',NULL,NULL,
                  ${input.nodeId},'','','auto','static','','',${existing?.createdAt ?? now},${now},NULL,NULL,NULL)
          ON CONFLICT (project_id) DO NOTHING
          RETURNING id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                    last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at`;
        if (rows[0]) return siteFromRow(rows[0]);
        const raced = await pgSiteByProject(input.projectId);
        if (raced && raced.status !== "deleted") return raced;
      } catch (error) {
        lastError = error;
        if (!isUniqueViolation(error)) throw error;
        if (input.slug) throw slugTaken();
      }
    }
    throw new HostingError("PUBLISH_FAILED", "Не удалось выделить уникальный адрес сайта: " + (lastError instanceof Error ? lastError.message : ""));
  }

  return withJsonLock(async () => {
    const state = await readJsonState();
    const existing = state.sites.find(site => site.projectId === input.projectId);
    if (existing && existing.status !== "deleted") return existing;
    if (input.slug && existing?.slug === input.slug) throw slugTaken("Этот адрес уже использовался этим сайтом");
    if (input.slug && (state.sites.some(site => site.slug === input.slug) || state.retiredSlugs.some(item => item.slug === input.slug))) {
      throw slugTaken();
    }
    let slug = input.slug ?? newHostingSlug();
    for (let attempt = 0; attempt < 8 && (state.sites.some(site => site.slug === slug) || state.retiredSlugs.some(item => item.slug === slug)); attempt++) {
      slug = newHostingSlug();
    }
    if (state.sites.some(site => site.slug === slug) || state.retiredSlugs.some(item => item.slug === slug)) {
      throw new HostingError("PUBLISH_FAILED", "Не удалось выделить уникальный адрес сайта");
    }
    if (existing && !state.retiredSlugs.some(item => item.slug === existing.slug && item.siteId === existing.id)) {
      state.retiredSlugs.push({ slug: existing.slug, siteId: existing.id });
    }
    const site: HostingSite = existing
      ? { ...existing, slug, status: "draft", activeReleaseId: null, publishingReleaseId: null, nodeId: input.nodeId, lastError: "", suspendReason: "", updatedAt: now, publishedAt: null, unpublishedAt: null, suspendedAt: null }
      : {
          id: randomUUID(),
          userId: input.userId,
          projectId: input.projectId,
          slug,
          status: "draft",
          activeReleaseId: null,
          publishingReleaseId: null,
          nodeId: input.nodeId,
          lastError: "",
          suspendReason: "",
          routingMode: "auto",
          // Новый сайт до первой публикации считается статическим; publish уточнит режим.
          effectiveRoutingMode: "static",
          seoAuditJson: "",
          seoAuditAt: null,
          createdAt: now,
          updatedAt: now,
          publishedAt: null,
          unpublishedAt: null,
          suspendedAt: null,
        };
    if (existing) Object.assign(state.sites[state.sites.indexOf(existing)], site);
    else state.sites.push(site);
    await writeJsonState(state);
    return site;
  });
}

/** Свободный сгенерированный адрес; история старых имён тоже считается занятой. */
async function pickGeneratedSlug(exclude?: string) {
  const { newHostingSlug } = await import("./slug.js");
  for (let attempt = 0; attempt < 8; attempt++) {
    const slug = newHostingSlug();
    if (slug !== exclude && !await pgRetiredSlug(slug) && !await pgSiteBySlug(slug)) return slug;
  }
  throw new HostingError("PUBLISH_FAILED", "Не удалось выделить уникальный адрес сайта");
}

/**
 * Меняет публичное имя сайта. Файловую систему переименовывает вызывающий код до этой
 * записи; здесь проверяются занятость адреса, незавершённая публикация и уникальность.
 * `expectedSlug` не даёт двум одновременным сменам адреса затереть друг друга.
 */
export async function renameSiteSlug(input: {
  siteId: string;
  expectedSlug: string;
  slug: string;
}): Promise<HostingSite> {
  if (!isHostingSlug(input.slug)) throw new HostingError("INVALID_SLUG", "Некорректный адрес сайта", 400);
  const now = new Date().toISOString();
  if (isPostgresEnabled()) {
    await initializeStorage();
    let output: HostingSite | null = null;
    const sites = sqlTable("sites");
    const history = sqlTable("hosting_slug_history");
    try {
      await ydbQuery().transaction({}, async tx => {
        const [rows] = await tx<SiteRow[]>`
          SELECT id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                 last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at
            FROM ${sites} WHERE id = ${input.siteId} FOR UPDATE`;
        const row = rows[0];
        if (!row) throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
        const site = siteFromRow(row);
        if (site.status === "deleted") throw new HostingError("SITE_DELETED", "Сайт удалён", 410);
        if (site.slug !== input.expectedSlug) throw slugTaken("Адрес уже изменился, обновите страницу");
        if (site.slug === input.slug) {
          output = site;
          return;
        }
        if (site.publishingReleaseId) throw new HostingBusyError(site.id, "Дождитесь окончания публикации, затем измените адрес");
        const [other] = await tx<Array<{ id: string }>>`
          SELECT id FROM ${sites} WHERE slug = ${input.slug} AND id <> ${site.id} LIMIT 1`;
        if (other[0]) throw slugTaken();
        const [retired] = await tx<Array<{ slug: string }>>`
          SELECT slug FROM ${history} WHERE slug = ${input.slug} AND site_id <> ${site.id} LIMIT 1`;
        if (retired[0]) throw slugTaken();
        const [updated] = await tx<SiteRow[]>`
          UPDATE ${sites}
             SET slug = ${input.slug}, updated_at = ${now}
           WHERE id = ${site.id}
           RETURNING id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                     last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at`;
        if (!updated[0]) throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
        await pgRememberRetiredSlug(site.slug, site.id, now, tx);
        output = siteFromRow(updated[0]);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw slugTaken();
      throw error;
    }
    if (!output) throw new HostingError("PUBLISH_FAILED", "Не удалось изменить адрес сайта");
    return output;
  }
  return withJsonLock(async () => {
    const state = await readJsonState();
    const site = state.sites.find(item => item.id === input.siteId);
    if (!site) throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
    if (site.status === "deleted") throw new HostingError("SITE_DELETED", "Сайт удалён", 410);
    if (site.slug !== input.expectedSlug) throw slugTaken("Адрес уже изменился, обновите страницу");
    if (site.slug === input.slug) return { ...site };
    if (site.publishingReleaseId) throw new HostingBusyError(site.id, "Дождитесь окончания публикации, затем измените адрес");
    if (state.sites.some(item => item.id !== site.id && item.slug === input.slug)) throw slugTaken();
    if (state.retiredSlugs.some(item => item.slug === input.slug && item.siteId !== site.id)) throw slugTaken();
    if (!state.retiredSlugs.some(item => item.slug === site.slug && item.siteId === site.id)) {
      state.retiredSlugs.push({ slug: site.slug, siteId: site.id });
    }
    Object.assign(site, { slug: input.slug, updatedAt: now });
    await writeJsonState(state);
    return { ...site };
  });
}

export async function beginPublish(input: BeginPublishInput): Promise<{ site: HostingSite; release: HostingRelease }> {
  const now = new Date().toISOString();
  if (isPostgresEnabled()) {
    await initializeStorage();
    let output: { site: HostingSite; release: HostingRelease } | null = null;
    const sites = sqlTable("sites");
    const releases = sqlTable("site_releases");
    await ydbQuery().transaction({}, async tx => {
      const [siteRows] = await tx<SiteRow[]>`
        SELECT id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
               last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at
          FROM ${sites} WHERE id = ${input.siteId} FOR UPDATE`;
      const row = siteRows[0];
      if (!row) throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
      const site = siteFromRow(row);
      if (site.userId !== input.userId) throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
      if (site.status === "suspended") throw new HostingError("SITE_SUSPENDED", "Сайт снят администратором", 409);
      if (site.status === "deleted") throw new HostingError("SITE_DELETED", "Сайт удалён", 410);
      if (site.publishingReleaseId) throw new HostingBusyError(site.id);
      const releaseId = randomUUID();
      const [releaseRows] = await tx<ReleaseRow[]>`
        INSERT INTO ${releases}
          (id,site_id,user_id,status,kind,bytes,stored_bytes,files,sha256,manifest_json,
           storage_key,manifest_key,error,build_log,route_manifest_json,routing_mode,node_id,created_at,ready_at,activated_at,deleted_at)
        VALUES (${releaseId},${site.id},${site.userId},'building',${input.kind},0,0,0,'','','','','','','','',${input.nodeId},${now},NULL,NULL,NULL)
        RETURNING id,site_id,user_id,status,kind,bytes,stored_bytes,files,sha256,manifest_json,
                  storage_key,manifest_key,error,build_log,route_manifest_json,routing_mode,node_id,created_at,ready_at,activated_at,deleted_at`;
      await tx`
        UPDATE ${sites}
           SET publishing_release_id = ${releaseId}, node_id = ${input.nodeId}, last_error = '', updated_at = ${now}
         WHERE id = ${site.id}`;
      output = {
        site: { ...site, publishingReleaseId: releaseId, nodeId: input.nodeId, lastError: "", updatedAt: now },
        release: releaseFromRow(releaseRows[0]),
      };
    });
    if (!output) throw new HostingBusyError(input.siteId);
    return output;
  }

  return withJsonLock(async () => {
    const state = await readJsonState();
    const site = requireSite(state, input.siteId);
    if (site.userId !== input.userId) throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
    if (site.status === "suspended") throw new HostingError("SITE_SUSPENDED", "Сайт снят администратором", 409);
    if (site.status === "deleted") throw new HostingError("SITE_DELETED", "Сайт удалён", 410);
    if (site.publishingReleaseId) throw new HostingBusyError(site.id);
    const release: HostingRelease = {
      id: randomUUID(),
      siteId: site.id,
      userId: site.userId,
      status: "building",
      kind: input.kind,
      bytes: 0,
      storedBytes: 0,
      files: 0,
      sha256: "",
      manifestJson: "",
      storageKey: "",
      manifestKey: "",
      error: "",
      buildLog: "",
      routeManifestJson: "",
      routingMode: "",
      nodeId: input.nodeId,
      createdAt: now,
      readyAt: null,
      activatedAt: null,
      deletedAt: null,
    };
    state.releases.push(release);
    Object.assign(site, { publishingReleaseId: release.id, nodeId: input.nodeId, lastError: "", updatedAt: now });
    await writeJsonState(state);
    return { site: { ...site }, release: { ...release } };
  });
}

export async function finishPublish(input: FinishPublishInput): Promise<{ site: HostingSite; release: HostingRelease }> {
  const now = new Date().toISOString();
  if (isPostgresEnabled()) {
    await initializeStorage();
    let output: { site: HostingSite; release: HostingRelease } | null = null;
    const sites = sqlTable("sites");
    const releases = sqlTable("site_releases");
    await ydbQuery().transaction({}, async tx => {
      const [siteRows] = await tx<SiteRow[]>`
        SELECT id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
               last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at
          FROM ${sites} WHERE id = ${input.siteId} FOR UPDATE`;
      const row = siteRows[0];
      if (!row) throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
      const site = siteFromRow(row);
      if (site.userId !== input.userId) throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
      if (site.status === "suspended") throw new HostingError("SITE_SUSPENDED", "Сайт снят администратором", 409);
      if (site.status === "deleted") throw new HostingError("SITE_DELETED", "Сайт удалён", 410);
      if (site.publishingReleaseId !== input.releaseId) {
        throw new HostingError("RELEASE_NOT_FOUND", "Публикация больше не активна", 409);
      }
      const [releaseRows] = await tx<ReleaseRow[]>`
        UPDATE ${releases}
           SET status = 'ready', kind = ${input.kind}, bytes = ${input.bytes}, stored_bytes = ${input.storedBytes ?? 0},
               files = ${input.files}, sha256 = ${input.sha256}, manifest_json = ${input.manifestJson},
               storage_key = ${input.storageKey ?? ""}, manifest_key = ${input.manifestKey ?? ""},
               route_manifest_json = ${input.routeManifestJson ?? ""},
               routing_mode = ${input.routingMode ?? ""},
               error = '', ready_at = ${now}, activated_at = ${now}, deleted_at = NULL
         WHERE id = ${input.releaseId} AND site_id = ${site.id} AND status = 'building'
         RETURNING id,site_id,user_id,status,kind,bytes,stored_bytes,files,sha256,manifest_json,
                   storage_key,manifest_key,error,build_log,route_manifest_json,routing_mode,node_id,created_at,ready_at,activated_at,deleted_at`;
      if (!releaseRows[0]) throw new HostingError("RELEASE_NOT_FOUND", "Релиз не найден", 404);
      const [updatedSiteRows] = await tx<SiteRow[]>`
        UPDATE ${sites}
           SET status = 'live', active_release_id = ${input.releaseId}, publishing_release_id = NULL,
               last_error = '', published_at = ${now}, unpublished_at = NULL, updated_at = ${now},
               effective_routing_mode = COALESCE(${input.routingMode ?? null}, effective_routing_mode),
               seo_audit_json = '', seo_audit_at = NULL
         WHERE id = ${site.id}
         RETURNING id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                   last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at`;
      output = { site: siteFromRow(updatedSiteRows[0]), release: releaseFromRow(releaseRows[0]) };
    });
    if (!output) throw new HostingError("PUBLISH_FAILED", "Не удалось зафиксировать публикацию");
    return output;
  }

  return withJsonLock(async () => {
    const state = await readJsonState();
    const site = requireSite(state, input.siteId);
    if (site.userId !== input.userId) throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
    if (site.status === "suspended") throw new HostingError("SITE_SUSPENDED", "Сайт снят администратором", 409);
    if (site.status === "deleted") throw new HostingError("SITE_DELETED", "Сайт удалён", 410);
    if (site.publishingReleaseId !== input.releaseId) throw new HostingError("RELEASE_NOT_FOUND", "Публикация больше не активна", 409);
    const release = requireRelease(state, input.releaseId);
    if (release.siteId !== site.id || release.status !== "building") throw new HostingError("RELEASE_NOT_FOUND", "Релиз не найден", 404);
    Object.assign(release, {
      status: "ready" satisfies ReleaseStatus,
      kind: input.kind,
      bytes: input.bytes,
      storedBytes: input.storedBytes ?? 0,
      files: input.files,
      sha256: input.sha256,
      manifestJson: input.manifestJson,
      storageKey: input.storageKey ?? "",
      manifestKey: input.manifestKey ?? "",
      routeManifestJson: input.routeManifestJson ?? "",
      routingMode: input.routingMode ?? "",
      error: "",
      readyAt: now,
      activatedAt: now,
      deletedAt: null,
    });
    Object.assign(site, {
      status: "live" satisfies SiteStatus,
      activeReleaseId: release.id,
      publishingReleaseId: null,
      lastError: "",
      effectiveRoutingMode: input.routingMode ?? site.effectiveRoutingMode,
      seoAuditJson: "",
      seoAuditAt: null,
      publishedAt: now,
      unpublishedAt: null,
      updatedAt: now,
    });
    await writeJsonState(state);
    return { site: { ...site }, release: { ...release } };
  });
}

/**
 * Переключает активный релиз на уже готовый. Это не публикация: файлы не собираются и не
 * копируются. Ссылка `current` переключается вызывающим кодом до вызова; здесь фиксируется
 * намерение в БД с той же блокировкой сайта, что и у публикации.
 */
export async function activateRelease(input: ActivateReleaseInput): Promise<{ site: HostingSite; release: HostingRelease }> {
  const now = new Date().toISOString();
  if (isPostgresEnabled()) {
    await initializeStorage();
    let output: { site: HostingSite; release: HostingRelease } | null = null;
    const sites = sqlTable("sites");
    const releases = sqlTable("site_releases");
    await ydbQuery().transaction({}, async tx => {
      const [siteRows] = await tx<SiteRow[]>`
        SELECT id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
               last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at
          FROM ${sites} WHERE id = ${input.siteId} FOR UPDATE`;
      const row = siteRows[0];
      if (!row) throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
      const site = siteFromRow(row);
      if (site.userId !== input.userId) throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
      if (site.status === "suspended") throw new HostingError("SITE_SUSPENDED", "Сайт снят администратором", 409);
      if (site.status === "deleted") throw new HostingError("SITE_DELETED", "Сайт удалён", 410);
      if (site.publishingReleaseId) throw new HostingBusyError(site.id);
      const [releaseRows] = await tx<ReleaseRow[]>`
        SELECT id,site_id,user_id,status,kind,bytes,stored_bytes,files,sha256,manifest_json,
               storage_key,manifest_key,error,build_log,route_manifest_json,routing_mode,node_id,created_at,ready_at,activated_at,deleted_at
          FROM ${releases}
         WHERE id = ${input.releaseId} AND site_id = ${site.id} AND status = 'ready'
         LIMIT 1`;
      if (!releaseRows[0]) throw new HostingError("RELEASE_NOT_READY", "Готовый релиз не найден", 404);
      const [updatedRows] = await tx<SiteRow[]>`
        UPDATE ${sites}
           SET status = 'live', active_release_id = ${input.releaseId}, publishing_release_id = NULL,
               last_error = '', unpublished_at = NULL, updated_at = ${now},
               effective_routing_mode = COALESCE(NULLIF(${releaseRows[0].routing_mode ?? ""}, ''), effective_routing_mode),
               seo_audit_json = '', seo_audit_at = NULL
         WHERE id = ${site.id}
         RETURNING id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                   last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at`;
      output = { site: siteFromRow(updatedRows[0]), release: releaseFromRow(releaseRows[0]) };
    });
    if (!output) throw new HostingError("PUBLISH_FAILED", "Не удалось переключить релиз");
    return output;
  }
  return withJsonLock(async () => {
    const state = await readJsonState();
    const site = requireSite(state, input.siteId);
    if (site.userId !== input.userId) throw new HostingError("SITE_NOT_FOUND", "Сайт не найден", 404);
    if (site.status === "suspended") throw new HostingError("SITE_SUSPENDED", "Сайт снят администратором", 409);
    if (site.status === "deleted") throw new HostingError("SITE_DELETED", "Сайт удалён", 410);
    if (site.publishingReleaseId) throw new HostingBusyError(site.id);
    const release = state.releases.find(item => item.id === input.releaseId && item.siteId === site.id);
    if (!release || release.status !== "ready") throw new HostingError("RELEASE_NOT_READY", "Готовый релиз не найден", 404);
    Object.assign(site, {
      status: "live" satisfies SiteStatus,
      activeReleaseId: release.id,
      publishingReleaseId: null,
      lastError: "",
      unpublishedAt: null,
      effectiveRoutingMode: release.routingMode || site.effectiveRoutingMode,
      seoAuditJson: "",
      seoAuditAt: null,
      updatedAt: now,
    });
    await writeJsonState(state);
    return { site: { ...site }, release: { ...release } };
  });
}

export async function failPublish(input: FailPublishInput): Promise<void> {
  const now = new Date().toISOString();
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sites = sqlTable("sites");
    const releases = sqlTable("site_releases");
    await ydbQuery().transaction({}, async tx => {
      await tx`
        UPDATE ${releases}
           SET status = 'failed', error = ${input.error.slice(0, 4_000)}, build_log = ${(input.buildLog ?? "").slice(-16_000)}
         WHERE id = ${input.releaseId} AND status = 'building'`;
      await tx`
        UPDATE ${sites}
           SET publishing_release_id = NULL, last_error = ${input.error.slice(0, 1_000)}, updated_at = ${now}
         WHERE id = ${input.siteId} AND publishing_release_id = ${input.releaseId}`;
    });
    return;
  }
  await withJsonLock(async () => {
    const state = await readJsonState();
    const release = state.releases.find(item => item.id === input.releaseId);
    if (release && release.status === "building") {
      Object.assign(release, { status: "failed", error: input.error.slice(0, 4_000), buildLog: (input.buildLog ?? "").slice(-16_000) });
    }
    const site = state.sites.find(item => item.id === input.siteId);
    if (site && site.publishingReleaseId === input.releaseId) {
      Object.assign(site, { publishingReleaseId: null, lastError: input.error.slice(0, 1_000), updatedAt: now });
    }
    await writeJsonState(state);
  });
}

export async function unpublishSite(siteId: string, now = new Date().toISOString()): Promise<HostingSite | null> {
  return changeSiteStatus(siteId, "unpublished", { updatedAt: now, unpublishedAt: now, publishingReleaseId: null });
}

export async function suspendSite(siteId: string, reason: string, now = new Date().toISOString()): Promise<HostingSite | null> {
  return changeSiteStatus(siteId, "suspended", {
    updatedAt: now,
    suspendedAt: now,
    suspendReason: reason.slice(0, 500),
    unpublishedAt: now,
    publishingReleaseId: null,
  });
}

export async function restoreSite(siteId: string, now = new Date().toISOString()): Promise<HostingSite | null> {
  return changeSiteStatus(siteId, "live", {
    updatedAt: now,
    suspendedAt: null,
    suspendReason: "",
    unpublishedAt: null,
  });
}

async function changeSiteStatus(
  siteId: string,
  status: SiteStatus,
  extra: Partial<Pick<HostingSite, "updatedAt" | "publishedAt" | "unpublishedAt" | "suspendedAt" | "suspendReason" | "publishingReleaseId">>,
): Promise<HostingSite | null> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("sites");
    const [rows] = await ydbQuery()<SiteRow[]>`
      UPDATE ${table}
         SET status = ${status},
             publishing_release_id = ${extra.publishingReleaseId === undefined ? null : extra.publishingReleaseId},
             updated_at = ${extra.updatedAt ?? new Date().toISOString()},
             unpublished_at = ${extra.unpublishedAt === undefined ? null : extra.unpublishedAt},
             suspended_at = ${extra.suspendedAt === undefined ? null : extra.suspendedAt},
             suspend_reason = ${extra.suspendReason ?? ""}
       WHERE id = ${siteId}
       RETURNING id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                 last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at`;
    return rows[0] ? siteFromRow(rows[0]) : null;
  }
  return withJsonLock(async () => {
    const state = await readJsonState();
    const site = state.sites.find(item => item.id === siteId);
    if (!site) return null;
    Object.assign(site, { status }, extra);
    await writeJsonState(state);
    return { ...site };
  });
}

/**
 * Помечает сайт удалённым до удаления файлов. `active_release_id` очищается, чтобы
 * reconcile не пытался восстановить current; строки релизов получают `deleted`.
 */
export async function markSiteDeleted(siteId: string, now = new Date().toISOString()): Promise<HostingSite | null> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    let output: HostingSite | null = null;
    const sites = sqlTable("sites");
    const releases = sqlTable("site_releases");
    await ydbQuery().transaction({}, async tx => {
      await tx`UPDATE ${releases} SET status = 'deleted', deleted_at = ${now} WHERE site_id = ${siteId}`;
      const [rows] = await tx<SiteRow[]>`
        UPDATE ${sites}
           SET status = 'deleted', active_release_id = NULL, publishing_release_id = NULL, updated_at = ${now}
         WHERE id = ${siteId}
         RETURNING id,user_id,project_id,slug,status,active_release_id,publishing_release_id,node_id,
                   last_error,suspend_reason,routing_mode,effective_routing_mode,seo_audit_json,seo_audit_at,created_at,updated_at,published_at,unpublished_at,suspended_at`;
      output = rows[0] ? siteFromRow(rows[0]) : null;
      // Удаление сайта освобождает hostname: иначе домен навсегда остался бы привязан к
      // tombstone-сайту и не мог быть подключён к новому. Делаем это в той же транзакции.
      await deleteDomainGroupsForSite(siteId, tx);
    });
    return output;
  }
  return withJsonLock(async () => {
    const state = await readJsonState();
    const site = state.sites.find(item => item.id === siteId);
    if (!site) return null;
    for (const release of state.releases) {
      if (release.siteId === siteId) Object.assign(release, { status: "deleted", deletedAt: now });
    }
    Object.assign(site, { status: "deleted", activeReleaseId: null, publishingReleaseId: null, updatedAt: now });
    await writeJsonState(state);
    await deleteDomainGroupsForSite(siteId);
    return { ...site };
  });
}

/** Список готовых релизов, которые можно удалить, не трогая активный. */
export async function staleReleases(siteId: string, activeReleaseId: string | null, keep: number): Promise<HostingRelease[]> {
  const all = await listReleases(siteId, 100);
  const ready = all.filter(release => release.status === "ready" && release.id !== activeReleaseId);
  return ready.slice(Math.max(0, keep - (activeReleaseId ? 1 : 0)));
}

export async function markReleaseDeleted(releaseId: string): Promise<boolean> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const [rows] = await ydbQuery()<Array<{ id: string }>>`
      UPDATE ${sqlTable("site_releases")}
         SET status = 'deleted', deleted_at = ${new Date().toISOString()}
       WHERE id = ${releaseId}
         AND status <> 'building'
         AND NOT EXISTS (
           SELECT 1 FROM ${sqlTable("sites")} WHERE active_release_id = ${releaseId}
         )
       RETURNING id`;
    return rows.length > 0;
  }
  return withJsonLock(async () => {
    const state = await readJsonState();
    const release = state.releases.find(item => item.id === releaseId);
    if (!release) return false;
    const tag = state.sites.find(site => site.activeReleaseId === releaseId);
    if (tag || release.status === "building") return false;
    Object.assign(release, { status: "deleted", deletedAt: release.deletedAt ?? new Date().toISOString() });
    await writeJsonState(state);
    return true;
  });
}

/** Убирает строку уже помеченного удалённым релиза: история не должна копить шлейф. */
export async function deleteDeletedReleaseRow(releaseId: string): Promise<void> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    await ydbQuery()`
      DELETE FROM ${sqlTable("site_releases")}
       WHERE id = ${releaseId} AND status = 'deleted'
         AND NOT EXISTS (
           SELECT 1 FROM ${sqlTable("sites")} WHERE active_release_id = ${releaseId}
         )`;
    return;
  }
  await withJsonLock(async () => {
    const state = await readJsonState();
    const active = state.sites.some(site => site.activeReleaseId === releaseId);
    if (active) return;
    const index = state.releases.findIndex(item => item.id === releaseId && item.status === "deleted");
    if (index < 0) return;
    state.releases.splice(index, 1);
    await writeJsonState(state);
  });
}

/** Брошенные сборки после перезапуска сервера: не держат сайт в `building` навсегда. */
export async function markStaleBuilds(maxAgeMs = 30 * 60_000): Promise<number> {
  const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
  const now = new Date().toISOString();
  if (isPostgresEnabled()) {
    await initializeStorage();
    const releases = sqlTable("site_releases");
    const sites = sqlTable("sites");
    let changed = 0;
    await ydbQuery().transaction({}, async tx => {
      const [rows] = await tx<Array<{ id: string; site_id: string }>>`
        UPDATE ${releases}
           SET status = 'failed', error = 'Сервер перезапустился во время публикации'
         WHERE status = 'building' AND created_at < ${cutoff}
         RETURNING id,site_id`;
      changed = rows.length;
      for (const row of rows) {
        await tx`
          UPDATE ${sites}
             SET publishing_release_id = NULL,
                 last_error = 'Сервер перезапустился во время публикации',
                 updated_at = ${now}
           WHERE id = ${row.site_id} AND publishing_release_id = ${row.id}`;
      }
    });
    return changed;
  }
  return withJsonLock(async () => {
    const state = await readJsonState();
    let changed = 0;
    for (const release of state.releases) {
      if (release.status !== "building" || release.createdAt >= cutoff) continue;
      Object.assign(release, { status: "failed", error: "Сервер перезапустился во время публикации" });
      const site = state.sites.find(item => item.id === release.siteId);
      if (site?.publishingReleaseId === release.id) {
        Object.assign(site, { publishingReleaseId: null, lastError: "Сервер перезапустился во время публикации", updatedAt: now });
      }
      changed++;
    }
    if (changed) await writeJsonState(state);
    return changed;
  });
}

/**
 * Метрики для внутреннего `/api/health`. В отличие от `hostingSummary`, это один агрегат
 * (в PostgreSQL) или один проход по JSON-состоянию, без N+1 запросов на каждый сайт: health
 * опрашивается часто и не должен сам создавать нагрузку на базу.
 */
export async function hostingHealth(): Promise<HostingHealth> {
  const cutoff = new Date(Date.now() - 86_400_000).toISOString();
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sites = sqlTable("sites");
    const releases = sqlTable("site_releases");
    const [rows] = await ydbQuery()<Array<{
      sites: number | string | bigint;
      live: number | string | bigint;
      releases: number | string | bigint;
      bytes: number | string | bigint;
      last_publish_at: string | null;
      failures24h: number | string | bigint;
    }>>`
      SELECT
        (SELECT count(*) FROM ${sites} WHERE status <> 'deleted') AS sites,
        (SELECT count(*) FROM ${sites} WHERE status = 'live') AS live,
        (SELECT count(*) FROM ${releases} r JOIN ${sites} s ON s.id = r.site_id
          WHERE r.status = 'ready' AND s.status <> 'deleted') AS releases,
        (SELECT COALESCE(sum(r.bytes), 0) FROM ${releases} r JOIN ${sites} s ON s.id = r.site_id
          WHERE r.status = 'ready' AND s.status <> 'deleted') AS bytes,
        (SELECT max(published_at) FROM ${sites} WHERE status <> 'deleted') AS last_publish_at,
        (SELECT count(*) FROM ${sites}
          WHERE status <> 'deleted' AND last_error <> '' AND updated_at > ${cutoff}) AS failures24h`;
    const row = rows[0];
    return {
      sites: toNumber(row?.sites),
      live: toNumber(row?.live),
      releases: toNumber(row?.releases),
      bytes: toNumber(row?.bytes),
      lastPublishAt: row?.last_publish_at ?? null,
      failures24h: toNumber(row?.failures24h),
    };
  }
  return withJsonLock(async () => {
    const state = await readJsonState();
    const visible = state.sites.filter(site => site.status !== "deleted");
    const visibleIds = new Set(visible.map(site => site.id));
    const ready = state.releases.filter(release => release.status === "ready" && visibleIds.has(release.siteId));
    const lastPublishAt = visible.reduce<string | null>(
      (latest, site) => (site.publishedAt && (!latest || site.publishedAt > latest) ? site.publishedAt : latest),
      null,
    );
    return {
      sites: visible.length,
      live: visible.filter(site => site.status === "live").length,
      releases: ready.length,
      bytes: ready.reduce((sum, release) => sum + release.bytes, 0),
      lastPublishAt,
      failures24h: visible.filter(site => site.lastError && site.updatedAt > cutoff).length,
    };
  });
}

export async function hostingSummary(): Promise<HostingSummary> {
  const sites = await listSites({ limit: 1_000 });
  const visible = sites.filter(site => site.status !== "deleted");
  let releases = 0;
  let bytes = 0;
  let lastPublishAt: string | null = null;
  for (const site of visible) {
    for (const release of await listReleases(site.id, 100)) {
      if (release.status !== "ready") continue;
      releases++;
      bytes += release.bytes;
    }
    if (site.publishedAt && (!lastPublishAt || site.publishedAt > lastPublishAt)) lastPublishAt = site.publishedAt;
  }
  const failures24h = visible.filter(site => site.lastError && site.updatedAt > new Date(Date.now() - 86_400_000).toISOString()).length;
  return {
    sites: visible.length,
    live: visible.filter(site => site.status === "live").length,
    releases,
    bytes,
    failures24h,
    lastPublishAt,
  };
}

/** Для тестов: JSON-хранилище не должно переживать тест. */
export async function resetHostingJsonStore() {
  await rm(jsonFile(), { force: true });
}
