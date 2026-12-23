import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { getTable, isPostgresEnabled, ydbQuery } from "../storage/pg.js";

/**
 * Хранилище доступов к «Интерпрайзу»: PostgreSQL в продакшене и JSON-файл в
 * локальной разработке и тестах. Модуль не знает про письма и тарифы — только записи.
 */

export type EnterpriseAccessStatus = "pending" | "accepted" | "revoked";

export type EnterpriseAccessRecord = {
  id: string;
  /** Почта, на которую выдан доступ (в нижнем регистре). */
  email: string;
  status: EnterpriseAccessStatus;
  note: string;
  /** SHA-256 одноразового токена из письма; пустая строка — ссылки нет. */
  tokenHash: string;
  createdAt: string;
  createdBy: string;
  createdByEmail: string;
  sentAt: string | null;
  /** До какого времени действует ссылка-приглашение. */
  expiresAt: string;
  acceptedAt: string | null;
  acceptedBy: string;
  /** Срок самого доступа после активации; `null` — без ограничения срока. */
  accessUntil: string | null;
  revokedAt: string | null;
  revokedBy: string;
};

type Data = { records: EnterpriseAccessRecord[] };

const FILE = "enterprise-access.json";

function dataFile(): string {
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), FILE);
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
  }
  return new Date(0).toISOString();
}

function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  return iso(value);
}

function normalizeRecord(raw: Partial<EnterpriseAccessRecord>): EnterpriseAccessRecord {
  return {
    id: typeof raw.id === "string" ? raw.id : "",
    email: typeof raw.email === "string" ? raw.email.trim().toLowerCase() : "",
    status: raw.status === "accepted" ? "accepted" : raw.status === "revoked" ? "revoked" : "pending",
    note: typeof raw.note === "string" ? raw.note : "",
    tokenHash: typeof raw.tokenHash === "string" ? raw.tokenHash : "",
    createdAt: iso(raw.createdAt),
    createdBy: typeof raw.createdBy === "string" ? raw.createdBy : "",
    createdByEmail: typeof raw.createdByEmail === "string" ? raw.createdByEmail : "",
    sentAt: isoOrNull(raw.sentAt),
    expiresAt: iso(raw.expiresAt),
    acceptedAt: isoOrNull(raw.acceptedAt),
    acceptedBy: typeof raw.acceptedBy === "string" ? raw.acceptedBy : "",
    accessUntil: isoOrNull(raw.accessUntil),
    revokedAt: isoOrNull(raw.revokedAt),
    revokedBy: typeof raw.revokedBy === "string" ? raw.revokedBy : "",
  };
}

async function readData(): Promise<Data> {
  try {
    const parsed = JSON.parse(await readFile(dataFile(), "utf8")) as Partial<Data> | null;
    return {
      records: Array.isArray(parsed?.records) ? parsed.records.map(normalizeRecord) : [],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { records: [] };
    console.warn("[enterprise-access] не удалось прочитать файл хранилища", error);
    return { records: [] };
  }
}

async function writeData(data: Data): Promise<void> {
  const file = dataFile();
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(temp, file);
}

type AccessRow = {
  id: string;
  email: string;
  status: string;
  note: string;
  token_hash: string;
  created_at: unknown;
  created_by: string;
  created_by_email: string;
  sent_at: unknown;
  expires_at: unknown;
  accepted_at: unknown;
  accepted_by: string;
  access_until: unknown;
  revoked_at: unknown;
  revoked_by: string;
};

function fromRow(row: AccessRow): EnterpriseAccessRecord {
  return normalizeRecord({
    id: row.id,
    email: row.email,
    status: row.status as EnterpriseAccessStatus,
    note: row.note,
    tokenHash: row.token_hash,
    createdAt: iso(row.created_at),
    createdBy: row.created_by,
    createdByEmail: row.created_by_email,
    sentAt: isoOrNull(row.sent_at),
    expiresAt: iso(row.expires_at),
    acceptedAt: isoOrNull(row.accepted_at),
    acceptedBy: row.accepted_by,
    accessUntil: isoOrNull(row.access_until),
    revokedAt: isoOrNull(row.revoked_at),
    revokedBy: row.revoked_by,
  });
}

export async function listEnterpriseAccessRecords(): Promise<EnterpriseAccessRecord[]> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<AccessRow[]>`
      SELECT id, email, status, note, token_hash, created_at, created_by, created_by_email,
             sent_at, expires_at, accepted_at, accepted_by, access_until, revoked_at, revoked_by
      FROM ${sql.identifier(getTable("enterprise_access"))}
      ORDER BY created_at DESC
    `;
    return rows.map(fromRow);
  }
  const data = await readData();
  return [...data.records].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getEnterpriseAccessRecord(id: string): Promise<EnterpriseAccessRecord | null> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<AccessRow[]>`
      SELECT id, email, status, note, token_hash, created_at, created_by, created_by_email,
             sent_at, expires_at, accepted_at, accepted_by, access_until, revoked_at, revoked_by
      FROM ${sql.identifier(getTable("enterprise_access"))}
      WHERE id = ${id}
      LIMIT 1
    `;
    return rows[0] ? fromRow(rows[0]) : null;
  }
  const data = await readData();
  return data.records.find(record => record.id === id) ?? null;
}

export async function findEnterpriseAccessByTokenHash(tokenHash: string): Promise<EnterpriseAccessRecord | null> {
  if (!tokenHash) return null;
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<AccessRow[]>`
      SELECT id, email, status, note, token_hash, created_at, created_by, created_by_email,
             sent_at, expires_at, accepted_at, accepted_by, access_until, revoked_at, revoked_by
      FROM ${sql.identifier(getTable("enterprise_access"))}
      WHERE token_hash = ${tokenHash}
      LIMIT 1
    `;
    return rows[0] ? fromRow(rows[0]) : null;
  }
  const data = await readData();
  return data.records.find(record => record.tokenHash === tokenHash) ?? null;
}

/** Все записи, которые относятся к человеку: активированные им или выданные на его почту. */
export async function listEnterpriseAccessForUser(userId: string, email?: string): Promise<EnterpriseAccessRecord[]> {
  const address = (email ?? "").trim().toLowerCase();
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<AccessRow[]>`
      SELECT id, email, status, note, token_hash, created_at, created_by, created_by_email,
             sent_at, expires_at, accepted_at, accepted_by, access_until, revoked_at, revoked_by
      FROM ${sql.identifier(getTable("enterprise_access"))}
      WHERE accepted_by = ${userId} OR (status = 'accepted' AND email = ${address})
      ORDER BY created_at DESC
    `;
    return rows.map(fromRow);
  }
  const data = await readData();
  return data.records
    .filter(record => record.acceptedBy === userId || (record.status === "accepted" && address.length > 0 && record.email === address))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function createEnterpriseAccessRecord(record: EnterpriseAccessRecord): Promise<EnterpriseAccessRecord> {
  const normalized = normalizeRecord(record);
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("enterprise_access"))}
        (id, email, status, note, token_hash, created_at, created_by, created_by_email,
         sent_at, expires_at, accepted_at, accepted_by, access_until, revoked_at, revoked_by)
      VALUES (${normalized.id}, ${normalized.email}, ${normalized.status}, ${normalized.note}, ${normalized.tokenHash},
        ${normalized.createdAt}, ${normalized.createdBy}, ${normalized.createdByEmail}, ${normalized.sentAt},
        ${normalized.expiresAt}, ${normalized.acceptedAt}, ${normalized.acceptedBy}, ${normalized.accessUntil},
        ${normalized.revokedAt}, ${normalized.revokedBy})
    `;
    return normalized;
  }
  const data = await readData();
  data.records.push(normalized);
  await writeData(data);
  return normalized;
}

export async function updateEnterpriseAccessRecord(
  id: string,
  patch: Partial<Omit<EnterpriseAccessRecord, "id">>,
): Promise<EnterpriseAccessRecord | null> {
  const existing = await getEnterpriseAccessRecord(id);
  if (!existing) return null;
  const next = normalizeRecord({ ...existing, ...patch, id });
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      UPDATE ${sql.identifier(getTable("enterprise_access"))}
      SET email = ${next.email}, status = ${next.status}, note = ${next.note}, token_hash = ${next.tokenHash},
          created_at = ${next.createdAt}, created_by = ${next.createdBy}, created_by_email = ${next.createdByEmail},
          sent_at = ${next.sentAt}, expires_at = ${next.expiresAt}, accepted_at = ${next.acceptedAt},
          accepted_by = ${next.acceptedBy}, access_until = ${next.accessUntil}, revoked_at = ${next.revokedAt},
          revoked_by = ${next.revokedBy}
      WHERE id = ${id}
    `;
    return next;
  }
  const data = await readData();
  const index = data.records.findIndex(record => record.id === id);
  if (index === -1) return null;
  data.records[index] = next;
  await writeData(data);
  return next;
}
