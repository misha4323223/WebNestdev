import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { getTable, isPostgresEnabled, ydbQuery } from "../storage/ydb.js";
import { discardTempFile } from "../storage/temp-file.js";

/**
 * Подписки админ-приложения на Expo Push.
 *
 * Одно устройство — одна строка: постоянный `deviceId` из приложения обновляет запись, даже если
 * Expo выдал новый токен. Токен уникален, потому что Expo-адрес принадлежит одному устройству.
 * В бою данные лежат в PostgreSQL, локально — в JSON рядом с остальными админ-разделами.
 */

export const PUSH_TOPICS = [
  "signups",
  "payments",
  "incidents",
  "nodes",
  "support",
  "hosting",
  "showcase",
  "abuse",
  "visitors",
] as const;
export type PushTopic = (typeof PUSH_TOPICS)[number];

const TOPIC_IDS = new Set<string>(PUSH_TOPICS);
export const MAX_PUSH_FAILURES = 5;

export type PushSubscriptionRecord = {
  token: string;
  adminId: string;
  platform: string;
  deviceId: string;
  deviceName: string;
  appVersion: string;
  topics: PushTopic[];
  createdAt: string;
  updatedAt: string;
  failures: number;
  lastError: string;
  disabled: boolean;
};

export type UpsertPushSubscriptionInput = {
  token: string;
  adminId: string;
  platform: string;
  deviceId: string;
  deviceName?: string;
  appVersion?: string;
  topics?: unknown;
  now?: Date;
};

type PushRow = {
  token: string;
  admin_id: string;
  platform: string | null;
  device_id: string | null;
  device_name: string | null;
  app_version: string | null;
  topics: string | null;
  created_at: string;
  updated_at: string;
  failures: number | string | null;
  last_error: string | null;
  disabled: boolean | string | null;
};

let fileQueue: Promise<unknown> = Promise.resolve();

function withFileLock<T>(task: () => Promise<T>): Promise<T> {
  const result = fileQueue.then(task, task);
  fileQueue = result.then(() => undefined, () => undefined);
  return result;
}

function dataRoot() {
  return process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev");
}

function pushFile() {
  return path.join(dataRoot(), "admin", "push-subscriptions.json");
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await discardTempFile(temp);
    throw error;
  }
}

export function isExpoPushToken(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const token = value.trim();
  return token.length > "ExponentPushToken[".length && token.length <= 255 && token.startsWith("ExponentPushToken[");
}

/** Неизвестные темы отбрасываются; пустой массив означает «не слать ничего». */
export function normalizePushTopics(raw: unknown): PushTopic[] {
  if (!Array.isArray(raw)) return [];
  const result: PushTopic[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const topic = item.trim();
    if (!TOPIC_IDS.has(topic) || result.includes(topic as PushTopic)) continue;
    result.push(topic as PushTopic);
  }
  return result;
}

function parseTopics(raw: unknown): PushTopic[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    return normalizePushTopics(JSON.parse(raw));
  } catch {
    return [];
  }
}

function integer(value: unknown): number {
  const parsed = typeNumber(value);
  return parsed >= 0 ? Math.trunc(parsed) : 0;
}

function typeNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function bool(value: unknown): boolean {
  return value === true || value === "true" || value === 1 || value === "1";
}

function normalizeRecord(raw: Partial<PushSubscriptionRecord> | null | undefined): PushSubscriptionRecord | null {
  if (!raw || typeof raw.token !== "string" || !raw.token.trim()) return null;
  const token = raw.token.trim();
  const adminId = typeof raw.adminId === "string" ? raw.adminId : "";
  const deviceId = typeof raw.deviceId === "string" ? raw.deviceId : "";
  const createdAt = typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString();
  return {
    token,
    adminId,
    platform: typeof raw.platform === "string" && raw.platform ? raw.platform : "android",
    deviceId,
    deviceName: typeof raw.deviceName === "string" ? raw.deviceName : "",
    appVersion: typeof raw.appVersion === "string" ? raw.appVersion : "",
    topics: normalizePushTopics(raw.topics),
    createdAt,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : createdAt,
    failures: integer(raw.failures),
    lastError: typeof raw.lastError === "string" ? raw.lastError : "",
    disabled: bool(raw.disabled),
  };
}

function rowToRecord(row: PushRow): PushSubscriptionRecord {
  return {
    token: row.token,
    adminId: row.admin_id,
    platform: row.platform || "android",
    deviceId: row.device_id ?? "",
    deviceName: row.device_name ?? "",
    appVersion: row.app_version ?? "",
    topics: parseTopics(row.topics),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    failures: integer(row.failures),
    lastError: row.last_error ?? "",
    disabled: bool(row.disabled),
  };
}

function tableName() {
  return ydbQuery().identifier(getTable("admin_push_subscriptions"));
}

export async function listPushSubscriptions(): Promise<PushSubscriptionRecord[]> {
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<PushRow[]>`
      SELECT token, admin_id, platform, device_id, device_name, app_version, topics,
             created_at, updated_at, failures, last_error, disabled
      FROM ${tableName()}
      ORDER BY created_at
    `;
    return (rows ?? []).map(rowToRecord);
  }
  const stored = await readJson<Partial<PushSubscriptionRecord>[]>(pushFile(), []);
  return Array.isArray(stored)
    ? stored.map(normalizeRecord).filter((row): row is PushSubscriptionRecord => row !== null)
    : [];
}

export async function getPushSubscription(token: string): Promise<PushSubscriptionRecord | null> {
  const wanted = token.trim();
  if (!wanted) return null;
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<PushRow[]>`
      SELECT token, admin_id, platform, device_id, device_name, app_version, topics,
             created_at, updated_at, failures, last_error, disabled
      FROM ${tableName()}
      WHERE token = ${wanted}
      LIMIT 1
    `;
    return rows?.[0] ? rowToRecord(rows[0]) : null;
  }
  return (await listPushSubscriptions()).find(row => row.token === wanted) ?? null;
}

function nextRecord(
  existing: PushSubscriptionRecord | null,
  input: UpsertPushSubscriptionInput,
  nowIso: string,
): PushSubscriptionRecord {
  return {
    token: input.token.trim(),
    adminId: input.adminId,
    platform: input.platform,
    deviceId: input.deviceId.trim(),
    deviceName: (input.deviceName ?? "").trim(),
    appVersion: (input.appVersion ?? "").trim(),
    topics: normalizePushTopics(input.topics),
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
    failures: 0,
    lastError: "",
    disabled: false,
  };
}

/**
 * Сохраняет подписку. Смена Expo-токена на том же устройстве обновляет существующую строку;
 * если новый токен уже был у другой строки, старая строка удаляется, чтобы токен остался уникальным.
 */
export async function upsertPushSubscription(input: UpsertPushSubscriptionInput): Promise<PushSubscriptionRecord> {
  const token = input.token.trim();
  if (!isExpoPushToken(token)) throw new Error("Некорректный Expo-токен");
  const deviceId = input.deviceId.trim();
  const nowIso = (input.now ?? new Date()).toISOString();

  if (isPostgresEnabled()) {
    const table = tableName();
    let saved!: PushSubscriptionRecord;
    await ydbQuery().transaction({}, async tx => {
      const [rows] = await tx<PushRow[]>`
        SELECT token, admin_id, platform, device_id, device_name, app_version, topics,
               created_at, updated_at, failures, last_error, disabled
        FROM ${table}
        ORDER BY created_at
      `;
      const records = (rows ?? []).map(rowToRecord);
      const existing =
        records.find(row => deviceId && row.deviceId === deviceId) ??
        records.find(row => row.token === token) ??
        null;
      const next = nextRecord(existing, { ...input, deviceId }, nowIso);
      const conflicts = records.filter(row =>
        row.token === token || (deviceId && row.deviceId === deviceId),
      );
      for (const row of conflicts) {
        await tx`
          DELETE FROM ${table}
          WHERE token = ${row.token}
        `;
      }
      await tx`
        INSERT INTO ${table} (token, admin_id, platform, device_id, device_name, app_version, topics,
                              created_at, updated_at, failures, last_error, disabled)
        VALUES (${next.token}, ${next.adminId}, ${next.platform}, ${next.deviceId}, ${next.deviceName},
                ${next.appVersion}, ${JSON.stringify(next.topics)}, ${next.createdAt}, ${next.updatedAt},
                ${next.failures}, ${next.lastError}, ${next.disabled})
        ON CONFLICT (token) DO UPDATE SET
          admin_id = EXCLUDED.admin_id,
          platform = EXCLUDED.platform,
          device_id = EXCLUDED.device_id,
          device_name = EXCLUDED.device_name,
          app_version = EXCLUDED.app_version,
          topics = EXCLUDED.topics,
          created_at = EXCLUDED.created_at,
          updated_at = EXCLUDED.updated_at,
          failures = EXCLUDED.failures,
          last_error = EXCLUDED.last_error,
          disabled = EXCLUDED.disabled
      `;
      saved = next;
    });
    return saved;
  }

  return withFileLock(async () => {
    const rows = await listPushSubscriptions();
    const existing =
      rows.find(row => deviceId && row.deviceId === deviceId) ??
      rows.find(row => row.token === token) ??
      null;
    const next = nextRecord(existing, { ...input, deviceId }, nowIso);
    const kept = rows.filter(row =>
      row.token !== token && !(deviceId && row.deviceId === deviceId),
    );
    await writeJsonAtomic(pushFile(), [...kept, next]);
    return next;
  });
}

export async function deletePushSubscription(token: string): Promise<boolean> {
  const wanted = token.trim();
  if (!wanted) return false;
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<Array<{ token: string }>>`
      DELETE FROM ${tableName()}
      WHERE token = ${wanted}
      RETURNING token
    `;
    return Boolean(rows?.length);
  }
  return withFileLock(async () => {
    const rows = await listPushSubscriptions();
    const kept = rows.filter(row => row.token !== wanted);
    if (kept.length === rows.length) return false;
    await writeJsonAtomic(pushFile(), kept);
    return true;
  });
}

export async function markPushSuccess(token: string): Promise<PushSubscriptionRecord | null> {
  const wanted = token.trim();
  if (!wanted) return null;
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<PushRow[]>`
      UPDATE ${tableName()}
      SET failures = 0, last_error = ''
      WHERE token = ${wanted}
      RETURNING token, admin_id, platform, device_id, device_name, app_version, topics,
                created_at, updated_at, failures, last_error, disabled
    `;
    return rows?.[0] ? rowToRecord(rows[0]) : null;
  }
  return withFileLock(async () => {
    const rows = await listPushSubscriptions();
    const index = rows.findIndex(row => row.token === wanted);
    if (index < 0) return null;
    const next = { ...rows[index], failures: 0, lastError: "" };
    rows[index] = next;
    await writeJsonAtomic(pushFile(), rows);
    return next;
  });
}

export async function markPushFailure(token: string, error: string): Promise<PushSubscriptionRecord | null> {
  const wanted = token.trim();
  if (!wanted) return null;
  const message = error.replace(/\s+/g, " ").trim().slice(0, 500);
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<PushRow[]>`
      UPDATE ${tableName()}
      SET failures = failures + 1,
          last_error = ${message},
          disabled = (failures + 1) >= ${MAX_PUSH_FAILURES},
          updated_at = ${new Date().toISOString()}
      WHERE token = ${wanted}
      RETURNING token, admin_id, platform, device_id, device_name, app_version, topics,
                created_at, updated_at, failures, last_error, disabled
    `;
    return rows?.[0] ? rowToRecord(rows[0]) : null;
  }
  return withFileLock(async () => {
    const rows = await listPushSubscriptions();
    const index = rows.findIndex(row => row.token === wanted);
    if (index < 0) return null;
    const failures = rows[index].failures + 1;
    const next: PushSubscriptionRecord = {
      ...rows[index],
      failures,
      lastError: message,
      disabled: failures >= MAX_PUSH_FAILURES,
      updatedAt: new Date().toISOString(),
    };
    rows[index] = next;
    await writeJsonAtomic(pushFile(), rows);
    return next;
  });
}
