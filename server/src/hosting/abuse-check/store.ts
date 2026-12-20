import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { discardTempFile } from "../../storage/temp-file.js";
import { getTable, initializeStorage, isPostgresEnabled, ydbQuery } from "../../storage/pg.js";
import {
  HOSTING_ABUSE_CHECK_ACTIONS,
  HOSTING_ABUSE_CHECK_STATUSES,
  type HostingAbuseCheck,
  type HostingAbuseCheckAction,
  type HostingAbuseCheckStatus,
  type HostingAbuseFinding,
  type HostingAbuseSourceState,
  type HostingAbuseSources,
} from "./types.js";

/**
 * Хранилище результатов автопроверки: PostgreSQL (`hosting_abuse_checks`, миграция 011)
 * или JSON `<data>/hosting/abuse-checks.json` для локальной разработки и тестов.
 * Одна актуальная запись на сайт (последняя проверка); ключ — `site_id`.
 */

const DIR_NAME = "hosting";
const FILE_NAME = "abuse-checks.json";

function checksFile(): string {
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), DIR_NAME, FILE_NAME);
}

const jsonQueues = new Map<string, Promise<unknown>>();

function withJsonLock<T>(action: () => Promise<T>): Promise<T> {
  const key = checksFile();
  const previous = jsonQueues.get(key) ?? Promise.resolve();
  const next = previous.then(action, action);
  jsonQueues.set(key, next.then(() => undefined, () => undefined));
  return next;
}

function normalizeStatus(value: unknown): HostingAbuseCheckStatus {
  return typeof value === "string" && (HOSTING_ABUSE_CHECK_STATUSES as readonly string[]).includes(value)
    ? value as HostingAbuseCheckStatus
    : "error";
}

function normalizeAction(value: unknown): HostingAbuseCheckAction {
  return typeof value === "string" && (HOSTING_ABUSE_CHECK_ACTIONS as readonly string[]).includes(value)
    ? value as HostingAbuseCheckAction
    : "none";
}

function parseJson(value: unknown, fallback: unknown): unknown {
  if (typeof value !== "string" || !value.trim()) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function normalizeFindings(value: unknown): HostingAbuseFinding[] {
  const parsed = typeof value === "string" ? parseJson(value, []) : value;
  if (!Array.isArray(parsed)) return [];
  const findings: HostingAbuseFinding[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Partial<HostingAbuseFinding>;
    const source = raw.source === "web-risk" || raw.source === "urlhaus" || raw.source === "ai" ? raw.source : "heuristics";
    const severity = raw.severity === "critical" ? "critical" : "warning";
    const category = raw.category === "phishing" || raw.category === "malware" || raw.category === "fraud" || raw.category === "illegal-content"
      ? raw.category
      : "other";
    if (typeof raw.title !== "string") continue;
    findings.push({
      source,
      severity,
      category,
      title: raw.title,
      evidence: typeof raw.evidence === "string" ? raw.evidence : "",
    });
  }
  return findings;
}

function normalizeSourceState(value: unknown): HostingAbuseSourceState {
  if (!value || typeof value !== "object") return { state: "skipped" };
  const raw = value as { state?: unknown; detail?: unknown };
  const state = raw.state === "ok" || raw.state === "error" ? raw.state : "skipped";
  return {
    state,
    ...(typeof raw.detail === "string" && raw.detail ? { detail: raw.detail } : {}),
  };
}

function normalizeSources(value: unknown): HostingAbuseSources {
  const parsed = typeof value === "string" ? parseJson(value, {}) : value;
  const raw = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  return {
    heuristics: normalizeSourceState(raw.heuristics),
    webRisk: normalizeSourceState(raw.webRisk),
    urlhaus: normalizeSourceState(raw.urlhaus),
    ai: normalizeSourceState(raw.ai),
  };
}

function normalizeCheck(value: unknown): HostingAbuseCheck | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<HostingAbuseCheck>;
  if (typeof item.siteId !== "string" || typeof item.releaseId !== "string") return null;
  const checkedAt = typeof item.checkedAt === "string" ? item.checkedAt : new Date(0).toISOString();
  return {
    siteId: item.siteId,
    releaseId: item.releaseId,
    slug: typeof item.slug === "string" ? item.slug : "",
    userId: typeof item.userId === "string" ? item.userId : "",
    host: typeof item.host === "string" ? item.host : "",
    status: normalizeStatus(item.status),
    findings: normalizeFindings(item.findings),
    sources: normalizeSources(item.sources),
    contentSha256: typeof item.contentSha256 === "string" ? item.contentSha256 : "",
    action: normalizeAction(item.action),
    actionNote: typeof item.actionNote === "string" ? item.actionNote : "",
    checkedAt,
    updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : checkedAt,
  };
}

type CheckRow = {
  site_id: string;
  release_id: string;
  slug: string;
  user_id: string;
  host: string;
  status: string;
  action: string;
  findings_json: string;
  sources_json: string;
  content_sha256: string;
  action_note: string;
  checked_at: string;
  updated_at: string;
};

function checkFromRow(row: CheckRow): HostingAbuseCheck {
  return normalizeCheck({
    siteId: row.site_id,
    releaseId: row.release_id,
    slug: row.slug ?? "",
    userId: row.user_id ?? "",
    host: row.host ?? "",
    status: row.status,
    action: row.action,
    findings: parseJson(row.findings_json, []),
    sources: parseJson(row.sources_json, {}),
    contentSha256: row.content_sha256 ?? "",
    actionNote: row.action_note ?? "",
    checkedAt: row.checked_at,
    updatedAt: row.updated_at ?? row.checked_at,
  })!;
}

async function readJsonChecks(): Promise<HostingAbuseCheck[]> {
  try {
    const parsed = JSON.parse(await readFile(checksFile(), "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeCheck).filter((item): item is HostingAbuseCheck => item !== null);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    console.warn("[hosting] не удалось прочитать файл автопроверок", error);
    return [];
  }
}

async function writeJsonChecks(checks: HostingAbuseCheck[]): Promise<void> {
  const file = checksFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(checks, null, 2), { encoding: "utf8", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await discardTempFile(temp);
    throw error;
  }
}

export async function saveHostingAbuseCheck(check: HostingAbuseCheck): Promise<void> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("hosting_abuse_checks"))}
        (site_id, release_id, slug, user_id, host, status, action, findings_json, sources_json,
         content_sha256, action_note, checked_at, updated_at)
      VALUES (
        ${check.siteId}, ${check.releaseId}, ${check.slug}, ${check.userId}, ${check.host},
        ${check.status}, ${check.action}, ${JSON.stringify(check.findings)}, ${JSON.stringify(check.sources)},
        ${check.contentSha256}, ${check.actionNote}, ${check.checkedAt}, ${check.updatedAt}
      )
      ON CONFLICT (site_id) DO UPDATE SET
        release_id = EXCLUDED.release_id,
        slug = EXCLUDED.slug,
        user_id = EXCLUDED.user_id,
        host = EXCLUDED.host,
        status = EXCLUDED.status,
        action = EXCLUDED.action,
        findings_json = EXCLUDED.findings_json,
        sources_json = EXCLUDED.sources_json,
        content_sha256 = EXCLUDED.content_sha256,
        action_note = EXCLUDED.action_note,
        checked_at = EXCLUDED.checked_at,
        updated_at = EXCLUDED.updated_at
    `;
    return;
  }
  await withJsonLock(async () => {
    const checks = await readJsonChecks();
    const index = checks.findIndex(item => item.siteId === check.siteId);
    if (index >= 0) checks[index] = check;
    else checks.push(check);
    checks.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    await writeJsonChecks(checks);
  });
}

export async function getHostingAbuseCheck(siteId: string): Promise<HostingAbuseCheck | null> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const [rows] = await sql<CheckRow[]>`
      SELECT * FROM ${sql.identifier(getTable("hosting_abuse_checks"))}
       WHERE site_id = ${siteId}
       LIMIT 1
    `;
    return rows[0] ? checkFromRow(rows[0]) : null;
  }
  return (await readJsonChecks()).find(item => item.siteId === siteId) ?? null;
}

export type HostingAbuseCheckFilter = {
  status?: HostingAbuseCheckStatus;
  limit?: number;
  offset?: number;
};

export async function listHostingAbuseChecks(
  filter: HostingAbuseCheckFilter = {},
): Promise<{ checks: HostingAbuseCheck[]; total: number }> {
  const limit = Math.max(1, Math.min(200, Math.trunc(filter.limit ?? 50)));
  const offset = Math.max(0, Math.trunc(filter.offset ?? 0));
  const status = filter.status ?? null;
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const table = sql.identifier(getTable("hosting_abuse_checks"));
    const [rows] = await sql<CheckRow[]>`
      SELECT * FROM ${table}
       WHERE (${status}::text IS NULL OR status = ${status})
       ORDER BY checked_at DESC
       LIMIT ${limit} OFFSET ${offset}
    `;
    const [countRows] = await sql<Array<{ total: number | string | bigint }>>`
      SELECT count(*) AS total
        FROM ${table}
       WHERE (${status}::text IS NULL OR status = ${status})
    `;
    return { checks: rows.map(checkFromRow), total: Number(countRows[0]?.total ?? 0) };
  }
  const filtered = (await readJsonChecks())
    .filter(check => !filter.status || check.status === filter.status)
    .sort((left, right) => right.checkedAt.localeCompare(left.checkedAt));
  return { checks: filtered.slice(offset, offset + limit), total: filtered.length };
}
