import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { getTable, initializeStorage, isPostgresEnabled, ydbQuery } from "../storage/pg.js";
import type { ShowcaseCategory, ShowcaseEntry, ShowcaseEntryInput, ShowcaseEntryStatus } from "./types.js";

/**
 * Хранилище карточек витрины. Модуль не импортирует хостинг и проект: маршруты сами
 * проверяют статус сайта и владельца, поэтому у записи нет циклических зависимостей, а
 * выключение показа не трогает публикацию.
 *
 * В PostgreSQL таблица `showcase_entries` связана с сайтом по `site_id`; в JSON-режиме
 * (локальная разработка и тесты) записи лежат в `<data>/showcase/entries.json`.
 */

const SHOWCASE_DIR_NAME = "showcase";
const ENTRIES_FILE_NAME = "entries.json";

function entriesFile(): string {
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), SHOWCASE_DIR_NAME, ENTRIES_FILE_NAME);
}

const jsonQueues = new Map<string, Promise<unknown>>();

function withJsonLock<T>(action: () => Promise<T>): Promise<T> {
  const key = entriesFile();
  const previous = jsonQueues.get(key) ?? Promise.resolve();
  const next = previous.then(action, action);
  jsonQueues.set(key, next.then(() => undefined, () => undefined));
  return next;
}

function normalizeStatus(value: unknown): ShowcaseEntryStatus {
  return value === "hidden" || value === "pending" ? value : "approved";
}

async function readJsonEntries(): Promise<ShowcaseEntry[]> {
  try {
    const parsed = JSON.parse(await readFile(entriesFile(), "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is ShowcaseEntry =>
        Boolean(item) && typeof item === "object" && typeof (item as ShowcaseEntry).siteId === "string",
      )
      .map(entry => ({
        ...entry,
        summary: entry.summary ?? "",
        authorName: entry.authorName ?? "",
        coverUrl: entry.coverUrl ?? "",
        status: normalizeStatus(entry.status),
        moderationNote: entry.moderationNote ?? "",
      }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    console.warn("[showcase] не удалось прочитать файл хранилища", error);
    return [];
  }
}

async function writeJsonEntries(entries: ShowcaseEntry[]): Promise<void> {
  const file = entriesFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(entries, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(temp, file);
}

type EntryRow = {
  site_id: string;
  project_id: string;
  user_id: string;
  title: string;
  summary: string;
  category: string;
  author_name: string;
  cover_url: string;
  status: string;
  moderation_note: string;
  created_at: unknown;
  updated_at: unknown;
};

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
  }
  return new Date(0).toISOString();
}

function entryFromRow(row: EntryRow): ShowcaseEntry {
  return {
    siteId: row.site_id,
    projectId: row.project_id,
    userId: row.user_id,
    title: row.title,
    summary: row.summary ?? "",
    category: row.category as ShowcaseCategory,
    authorName: row.author_name ?? "",
    coverUrl: row.cover_url ?? "",
    status: normalizeStatus(row.status),
    moderationNote: row.moderation_note ?? "",
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export async function getShowcaseEntryBySite(siteId: string): Promise<ShowcaseEntry | null> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const [rows] = await sql<EntryRow[]>`
      SELECT site_id, project_id, user_id, title, summary, category, author_name, cover_url,
             status, moderation_note, created_at, updated_at
        FROM ${sql.identifier(getTable("showcase_entries"))}
       WHERE site_id = ${siteId}
       LIMIT 1
    `;
    return rows[0] ? entryFromRow(rows[0]) : null;
  }
  const entries = await readJsonEntries();
  return entries.find(entry => entry.siteId === siteId) ?? null;
}

export async function getShowcaseEntryByProject(projectId: string): Promise<ShowcaseEntry | null> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const [rows] = await sql<EntryRow[]>`
      SELECT site_id, project_id, user_id, title, summary, category, author_name, cover_url,
             status, moderation_note, created_at, updated_at
        FROM ${sql.identifier(getTable("showcase_entries"))}
       WHERE project_id = ${projectId}
       ORDER BY updated_at DESC
       LIMIT 1
    `;
    return rows[0] ? entryFromRow(rows[0]) : null;
  }
  const entries = await readJsonEntries();
  return entries
    .filter(entry => entry.projectId === projectId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
}

/**
 * Создаёт карточку или обновляет её текст. Статус, причина скрытия и обложка при обновлении
 * сохраняются: правка текста не должна снимать решение модератора или стирать готовый снимок.
 */
export async function upsertShowcaseEntry(input: ShowcaseEntryInput): Promise<ShowcaseEntry> {
  const now = input.now ?? new Date().toISOString();
  const status = input.status ?? "approved";
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const [rows] = await sql<EntryRow[]>`
      INSERT INTO ${sql.identifier(getTable("showcase_entries"))}
        (site_id, project_id, user_id, title, summary, category, author_name, cover_url,
         status, moderation_note, created_at, updated_at)
      VALUES (${input.siteId}, ${input.projectId}, ${input.userId}, ${input.title}, ${input.summary},
              ${input.category}, ${input.authorName}, '', ${status}, '', ${now}, ${now})
      ON CONFLICT (site_id) DO UPDATE SET
        project_id = EXCLUDED.project_id,
        user_id = EXCLUDED.user_id,
        title = EXCLUDED.title,
        summary = EXCLUDED.summary,
        category = EXCLUDED.category,
        author_name = EXCLUDED.author_name,
        updated_at = EXCLUDED.updated_at
      RETURNING site_id, project_id, user_id, title, summary, category, author_name, cover_url,
             status, moderation_note, created_at, updated_at
    `;
    return entryFromRow(rows[0]!);
  }
  return withJsonLock(async () => {
    const entries = await readJsonEntries();
    const index = entries.findIndex(entry => entry.siteId === input.siteId);
    if (index >= 0) {
      const existing = entries[index]!;
      const saved: ShowcaseEntry = {
        ...existing,
        projectId: input.projectId,
        userId: input.userId,
        title: input.title,
        summary: input.summary,
        category: input.category,
        authorName: input.authorName,
        updatedAt: now,
      };
      entries[index] = saved;
      await writeJsonEntries(entries);
      return saved;
    }
    const saved: ShowcaseEntry = {
      siteId: input.siteId,
      projectId: input.projectId,
      userId: input.userId,
      title: input.title,
      summary: input.summary,
      category: input.category,
      authorName: input.authorName,
      coverUrl: "",
      status,
      moderationNote: "",
      createdAt: now,
      updatedAt: now,
    };
    entries.push(saved);
    await writeJsonEntries(entries);
    return saved;
  });
}

export async function setShowcaseEntryCover(siteId: string, coverUrl: string, now = new Date().toISOString()): Promise<ShowcaseEntry | null> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const [rows] = await sql<EntryRow[]>`
      UPDATE ${sql.identifier(getTable("showcase_entries"))}
         SET cover_url = ${coverUrl}, updated_at = ${now}
       WHERE site_id = ${siteId}
       RETURNING site_id, project_id, user_id, title, summary, category, author_name, cover_url,
             status, moderation_note, created_at, updated_at
    `;
    return rows[0] ? entryFromRow(rows[0]) : null;
  }
  return withJsonLock(async () => {
    const entries = await readJsonEntries();
    const index = entries.findIndex(entry => entry.siteId === siteId);
    if (index < 0) return null;
    const saved: ShowcaseEntry = { ...entries[index]!, coverUrl, updatedAt: now };
    entries[index] = saved;
    await writeJsonEntries(entries);
    return saved;
  });
}

/**
 * Меняет статус карточки. Причина хранится только у скрытой карточки: при возврате на
 * витрину или отправке на проверку старое пояснение стирается.
 */
export async function setShowcaseEntryStatus(
  siteId: string,
  status: ShowcaseEntryStatus,
  note = "",
  now = new Date().toISOString(),
): Promise<ShowcaseEntry | null> {
  const moderationNote = status === "hidden" ? note : "";
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const [rows] = await sql<EntryRow[]>`
      UPDATE ${sql.identifier(getTable("showcase_entries"))}
         SET status = ${status}, moderation_note = ${moderationNote}, updated_at = ${now}
       WHERE site_id = ${siteId}
       RETURNING site_id, project_id, user_id, title, summary, category, author_name, cover_url,
             status, moderation_note, created_at, updated_at
    `;
    return rows[0] ? entryFromRow(rows[0]) : null;
  }
  return withJsonLock(async () => {
    const entries = await readJsonEntries();
    const index = entries.findIndex(entry => entry.siteId === siteId);
    if (index < 0) return null;
    const saved: ShowcaseEntry = { ...entries[index]!, status, moderationNote, updatedAt: now };
    entries[index] = saved;
    await writeJsonEntries(entries);
    return saved;
  });
}

export async function deleteShowcaseEntry(siteId: string): Promise<boolean> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const [rows] = await sql<Array<{ site_id: string }>>`
      DELETE FROM ${sql.identifier(getTable("showcase_entries"))}
       WHERE site_id = ${siteId}
       RETURNING site_id
    `;
    return rows.length > 0;
  }
  return withJsonLock(async () => {
    const entries = await readJsonEntries();
    const next = entries.filter(entry => entry.siteId !== siteId);
    if (next.length === entries.length) return false;
    await writeJsonEntries(next);
    return true;
  });
}

export async function listShowcaseEntries(status?: ShowcaseEntryStatus, limit = 200): Promise<ShowcaseEntry[]> {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const rows = status
      ? (await sql<EntryRow[]>`
          SELECT site_id, project_id, user_id, title, summary, category, author_name, cover_url,
             status, moderation_note, created_at, updated_at
            FROM ${sql.identifier(getTable("showcase_entries"))}
           WHERE status = ${status}
           ORDER BY updated_at DESC
           LIMIT ${safeLimit}
        `)[0]
      : (await sql<EntryRow[]>`
          SELECT site_id, project_id, user_id, title, summary, category, author_name, cover_url,
             status, moderation_note, created_at, updated_at
            FROM ${sql.identifier(getTable("showcase_entries"))}
           ORDER BY updated_at DESC
           LIMIT ${safeLimit}
        `)[0];
    return rows.map(entryFromRow);
  }
  const entries = await readJsonEntries();
  return entries
    .filter(entry => !status || entry.status === status)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, safeLimit);
}
