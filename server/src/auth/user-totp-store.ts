import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { decryptSecret, encryptSecret } from "../storage/secret-crypto.js";
import { getTable, isPostgresEnabled, ydbQuery } from "../storage/pg.js";

/**
 * Хранилище второго фактора пользователей (TOTP). Секреты лежат зашифрованными
 * тем же ключом, что и остальные секреты платформы; коды восстановления — только хешами.
 */

export type UserTotpData = {
  userId: string;
  pendingSecret: string;
  secret: string;
  enabled: boolean;
  recoveryHashes: string[];
  lastStep: number;
  createdAt: string;
  updatedAt: string;
};

type TotpRow = {
  user_id: string;
  pending_secret: string;
  secret: string;
  enabled: boolean;
  recovery_hashes_json: string;
  last_step: number | string;
  created_at: unknown;
  updated_at: unknown;
};

const FILE = "user-totp.json";

function file(): string {
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), FILE);
}

async function readJson(): Promise<UserTotpData[]> {
  try {
    const parsed = JSON.parse(await readFile(file(), "utf8")) as unknown;
    return Array.isArray(parsed) ? parsed as UserTotpData[] : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    console.warn("[user-totp] не удалось прочитать файл хранилища", error);
    return [];
  }
}

async function writeJson(rows: UserTotpData[]): Promise<void> {
  const target = file();
  await mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(rows, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(temp, target);
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
  }
  return new Date(0).toISOString();
}

function parseHashes(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function fromRow(row: TotpRow): UserTotpData {
  return {
    userId: row.user_id,
    pendingSecret: row.pending_secret ?? "",
    secret: row.secret ?? "",
    enabled: Boolean(row.enabled),
    recoveryHashes: parseHashes(row.recovery_hashes_json ?? "[]"),
    lastStep: Number(row.last_step ?? 0) || 0,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

/** Запись с уже расшифрованными секретами: наружу отдаёт только модуль проверки кода. */
export type DecryptedTotpData = Omit<UserTotpData, "pendingSecret" | "secret"> & {
  pendingSecretPlain: string;
  secretPlain: string;
};

function decryptValue(value: string): string {
  if (!value) return "";
  try {
    return decryptSecret(value);
  } catch (error) {
    console.warn("[user-totp] не удалось расшифровать секрет", error);
    return "";
  }
}

export async function getUserTotp(userId: string): Promise<DecryptedTotpData | null> {
  let row: UserTotpData | null = null;
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<TotpRow[]>`
      SELECT user_id, pending_secret, secret, enabled, recovery_hashes_json, last_step, created_at, updated_at
      FROM ${sql.identifier(getTable("user_totp"))}
      WHERE user_id = ${userId}
      LIMIT 1
    `;
    row = rows[0] ? fromRow(rows[0]) : null;
  } else {
    row = (await readJson()).find(item => item.userId === userId) ?? null;
  }
  if (!row) return null;
  return {
    ...row,
    pendingSecretPlain: decryptValue(row.pendingSecret),
    secretPlain: decryptValue(row.secret),
  };
}

export async function saveUserTotp(data: UserTotpData): Promise<void> {
  const now = new Date().toISOString();
  const stored: UserTotpData = {
    ...data,
    pendingSecret: data.pendingSecret ? encryptSecret(data.pendingSecret) : "",
    secret: data.secret ? encryptSecret(data.secret) : "",
    updatedAt: now,
    createdAt: data.createdAt || now,
  };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("user_totp"))}
        (user_id, pending_secret, secret, enabled, recovery_hashes_json, last_step, created_at, updated_at)
      VALUES (${stored.userId}, ${stored.pendingSecret}, ${stored.secret}, ${stored.enabled},
        ${JSON.stringify(stored.recoveryHashes)}, ${stored.lastStep}, ${stored.createdAt}, ${stored.updatedAt})
      ON CONFLICT (user_id) DO UPDATE SET
        pending_secret = EXCLUDED.pending_secret,
        secret = EXCLUDED.secret,
        enabled = EXCLUDED.enabled,
        recovery_hashes_json = EXCLUDED.recovery_hashes_json,
        last_step = EXCLUDED.last_step,
        updated_at = EXCLUDED.updated_at
    `;
    return;
  }
  const rows = await readJson();
  const index = rows.findIndex(item => item.userId === stored.userId);
  if (index >= 0) rows[index] = stored;
  else rows.push(stored);
  await writeJson(rows);
}

export async function deleteUserTotp(userId: string): Promise<void> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`DELETE FROM ${sql.identifier(getTable("user_totp"))} WHERE user_id = ${userId}`;
    return;
  }
  const rows = await readJson();
  await writeJson(rows.filter(item => item.userId !== userId));
}
