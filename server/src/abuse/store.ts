import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { discardTempFile } from "../storage/temp-file.js";
import path from "node:path";
import { getTable, initializeStorage, isPostgresEnabled, ydbQuery } from "../storage/pg.js";
import {
  ABUSE_CATEGORIES,
  ABUSE_STATUSES,
  type AbuseCategory,
  type AbuseComplaint,
  type AbuseComplaintDraft,
  type AbuseStatus,
  type AbuseTargetKind,
} from "./types.js";

/**
 * Хранилище жалоб: PostgreSQL (`abuse_complaints`, миграция 010) или JSON
 * `<data>/abuse/complaints.json` для локальной разработки и тестов.
 */

const DIR_NAME = "abuse";
const FILE_NAME = "complaints.json";

function complaintsFile(): string {
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), DIR_NAME, FILE_NAME);
}

const jsonQueues = new Map<string, Promise<unknown>>();

function withJsonLock<T>(action: () => Promise<T>): Promise<T> {
  const key = complaintsFile();
  const previous = jsonQueues.get(key) ?? Promise.resolve();
  const next = previous.then(action, action);
  jsonQueues.set(key, next.then(() => undefined, () => undefined));
  return next;
}

function normalizeCategory(value: unknown): AbuseCategory {
  return typeof value === "string" && (ABUSE_CATEGORIES as readonly string[]).includes(value)
    ? value as AbuseCategory
    : "other";
}

function normalizeStatus(value: unknown): AbuseStatus {
  return typeof value === "string" && (ABUSE_STATUSES as readonly string[]).includes(value)
    ? value as AbuseStatus
    : "new";
}

function normalizeKind(value: unknown): AbuseTargetKind {
  return value === "platform" || value === "custom" ? value : "unknown";
}

function normalizeComplaint(value: unknown): AbuseComplaint | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<AbuseComplaint>;
  if (typeof item.id !== "string" || typeof item.targetUrl !== "string" || typeof item.createdAt !== "string") return null;
  return {
    id: item.id,
    targetUrl: item.targetUrl,
    targetHost: typeof item.targetHost === "string" ? item.targetHost : "",
    targetKind: normalizeKind(item.targetKind),
    siteId: typeof item.siteId === "string" ? item.siteId : "",
    siteSlug: typeof item.siteSlug === "string" ? item.siteSlug : "",
    siteOwnerId: typeof item.siteOwnerId === "string" ? item.siteOwnerId : "",
    category: normalizeCategory(item.category),
    description: typeof item.description === "string" ? item.description : "",
    evidence: typeof item.evidence === "string" ? item.evidence : "",
    name: typeof item.name === "string" ? item.name : "",
    contactEmail: typeof item.contactEmail === "string" ? item.contactEmail : "",
    status: normalizeStatus(item.status),
    adminNote: typeof item.adminNote === "string" ? item.adminNote : "",
    handledBy: typeof item.handledBy === "string" ? item.handledBy : "",
    handledByLabel: typeof item.handledByLabel === "string" ? item.handledByLabel : "",
    handledAt: typeof item.handledAt === "string" ? item.handledAt : null,
    createdAt: item.createdAt,
    updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : item.createdAt,
  };
}

async function readJsonComplaints(): Promise<AbuseComplaint[]> {
  try {
    const parsed = JSON.parse(await readFile(complaintsFile(), "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeComplaint).filter((item): item is AbuseComplaint => item !== null);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    console.warn("[abuse] не удалось прочитать файл жалоб", error);
    return [];
  }
}

async function writeJsonComplaints(complaints: AbuseComplaint[]): Promise<void> {
  const file = complaintsFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(complaints, null, 2), { encoding: "utf8", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await discardTempFile(temp);
    throw error;
  }
}

type ComplaintRow = {
  id: string;
  target_url: string;
  target_host: string;
  target_kind: string;
  site_id: string;
  site_slug: string;
  site_owner_id: string;
  category: string;
  description: string;
  evidence: string;
  name: string;
  contact_email: string;
  status: string;
  admin_note: string;
  handled_by: string;
  handled_by_label: string;
  handled_at: string | null;
  created_at: string;
  updated_at: string;
};

function complaintFromRow(row: ComplaintRow): AbuseComplaint {
  return {
    id: row.id,
    targetUrl: row.target_url,
    targetHost: row.target_host,
    targetKind: normalizeKind(row.target_kind),
    siteId: row.site_id ?? "",
    siteSlug: row.site_slug ?? "",
    siteOwnerId: row.site_owner_id ?? "",
    category: normalizeCategory(row.category),
    description: row.description ?? "",
    evidence: row.evidence ?? "",
    name: row.name ?? "",
    contactEmail: row.contact_email ?? "",
    status: normalizeStatus(row.status),
    adminNote: row.admin_note ?? "",
    handledBy: row.handled_by ?? "",
    handledByLabel: row.handled_by_label ?? "",
    handledAt: row.handled_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
  };
}

export async function createAbuseComplaint(
  draft: AbuseComplaintDraft,
  now = new Date().toISOString(),
): Promise<AbuseComplaint> {
  const complaint: AbuseComplaint = {
    id: randomUUID(),
    ...draft,
    status: "new",
    adminNote: "",
    handledBy: "",
    handledByLabel: "",
    handledAt: null,
    createdAt: now,
    updatedAt: now,
  };
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("abuse_complaints"))}
        (id, target_url, target_host, target_kind, site_id, site_slug, site_owner_id, category, description,
         evidence, name, contact_email, status, admin_note, handled_by, handled_by_label, handled_at, created_at, updated_at)
      VALUES (${complaint.id}, ${complaint.targetUrl}, ${complaint.targetHost}, ${complaint.targetKind},
              ${complaint.siteId}, ${complaint.siteSlug}, ${complaint.siteOwnerId}, ${complaint.category},
              ${complaint.description}, ${complaint.evidence}, ${complaint.name}, ${complaint.contactEmail},
              ${complaint.status}, ${complaint.adminNote}, ${complaint.handledBy}, ${complaint.handledByLabel},
              ${complaint.handledAt}, ${complaint.createdAt}, ${complaint.updatedAt})
    `;
    return complaint;
  }
  await withJsonLock(async () => {
    const complaints = await readJsonComplaints();
    complaints.push(complaint);
    await writeJsonComplaints(complaints);
  });
  return complaint;
}

export async function getAbuseComplaint(id: string): Promise<AbuseComplaint | null> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const [rows] = await sql<ComplaintRow[]>`
      SELECT * FROM ${sql.identifier(getTable("abuse_complaints"))}
       WHERE id = ${id}
       LIMIT 1
    `;
    return rows[0] ? complaintFromRow(rows[0]) : null;
  }
  return (await readJsonComplaints()).find(complaint => complaint.id === id) ?? null;
}

export type AbuseComplaintFilter = {
  status?: AbuseStatus;
  siteId?: string;
  limit?: number;
  offset?: number;
};

export async function listAbuseComplaints(
  filter: AbuseComplaintFilter = {},
): Promise<{ complaints: AbuseComplaint[]; total: number }> {
  const limit = Math.max(1, Math.min(200, Math.trunc(filter.limit ?? 50)));
  const offset = Math.max(0, Math.trunc(filter.offset ?? 0));
  const status = filter.status ?? null;
  const siteId = filter.siteId ?? null;
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const table = sql.identifier(getTable("abuse_complaints"));
    const [rows] = await sql<ComplaintRow[]>`
      SELECT * FROM ${table}
       WHERE (${status}::text IS NULL OR status = ${status})
         AND (${siteId}::text IS NULL OR site_id = ${siteId})
       ORDER BY created_at DESC
       LIMIT ${limit} OFFSET ${offset}
    `;
    const [countRows] = await sql<Array<{ total: number | string | bigint }>>`
      SELECT count(*) AS total
        FROM ${table}
       WHERE (${status}::text IS NULL OR status = ${status})
         AND (${siteId}::text IS NULL OR site_id = ${siteId})
    `;
    return { complaints: rows.map(complaintFromRow), total: Number(countRows[0]?.total ?? 0) };
  }
  const filtered = (await readJsonComplaints())
    .filter(complaint => (!filter.status || complaint.status === filter.status) && (!filter.siteId || complaint.siteId === filter.siteId))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  return { complaints: filtered.slice(offset, offset + limit), total: filtered.length };
}

export async function updateAbuseComplaintStatus(
  id: string,
  input: {
    status: AbuseStatus;
    /** Не передан — оставить прежнюю заметку; пустая строка очищает. */
    adminNote?: string;
    adminId: string;
    adminLabel: string;
    now?: string;
  },
): Promise<AbuseComplaint | null> {
  const now = input.now ?? new Date().toISOString();
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const note = input.adminNote ?? null;
    const [rows] = await sql<ComplaintRow[]>`
      UPDATE ${sql.identifier(getTable("abuse_complaints"))}
         SET status = ${input.status},
             admin_note = COALESCE(${note}, admin_note),
             handled_by = ${input.adminId},
             handled_by_label = ${input.adminLabel},
             handled_at = ${now},
             updated_at = ${now}
       WHERE id = ${id}
       RETURNING *
    `;
    return rows[0] ? complaintFromRow(rows[0]) : null;
  }
  return withJsonLock(async () => {
    const complaints = await readJsonComplaints();
    const index = complaints.findIndex(complaint => complaint.id === id);
    if (index < 0) return null;
    const existing = complaints[index]!;
    const updated: AbuseComplaint = {
      ...existing,
      status: input.status,
      adminNote: input.adminNote ?? existing.adminNote,
      handledBy: input.adminId,
      handledByLabel: input.adminLabel,
      handledAt: now,
      updatedAt: now,
    };
    complaints[index] = updated;
    await writeJsonComplaints(complaints);
    return updated;
  });
}
