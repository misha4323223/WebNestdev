import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { discardTempFile } from "../storage/temp-file.js";
import path from "node:path";
import { getTable, initializeStorage, isPostgresEnabled, ydbQuery } from "../storage/pg.js";
import type { NewAddressEvent, NewAddressKind } from "./address-rate.js";

/**
 * Хранилище событий новых адресов. Как и остальные новые модули, работает в двух режимах:
 * PostgreSQL (таблица `hosting_address_events`, миграция 010) и JSON для локальной разработки
 * и тестов (`<data>/hosting/address-events.json`).
 */

const DIR_NAME = "hosting";
const FILE_NAME = "address-events.json";

function eventsFile(): string {
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), DIR_NAME, FILE_NAME);
}

const jsonQueues = new Map<string, Promise<unknown>>();

function withJsonLock<T>(action: () => Promise<T>): Promise<T> {
  const key = eventsFile();
  const previous = jsonQueues.get(key) ?? Promise.resolve();
  const next = previous.then(action, action);
  jsonQueues.set(key, next.then(() => undefined, () => undefined));
  return next;
}

function normalizeKind(value: unknown): NewAddressKind {
  return value === "slug-change" ? "slug-change" : "first-publish";
}

function normalizeEvent(value: unknown): NewAddressEvent | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<NewAddressEvent>;
  if (typeof item.id !== "string" || typeof item.userId !== "string" || typeof item.createdAt !== "string") return null;
  return {
    id: item.id,
    userId: item.userId,
    siteId: typeof item.siteId === "string" ? item.siteId : "",
    slug: typeof item.slug === "string" ? item.slug : "",
    kind: normalizeKind(item.kind),
    releaseId: typeof item.releaseId === "string" ? item.releaseId : "",
    createdAt: item.createdAt,
  };
}

async function readJsonEvents(): Promise<NewAddressEvent[]> {
  try {
    const parsed = JSON.parse(await readFile(eventsFile(), "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeEvent).filter((event): event is NewAddressEvent => event !== null);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    console.warn("[hosting] не удалось прочитать события новых адресов", error);
    return [];
  }
}

async function writeJsonEvents(events: NewAddressEvent[]): Promise<void> {
  const file = eventsFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(events, null, 2), { encoding: "utf8", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await discardTempFile(temp);
    throw error;
  }
}

type EventRow = {
  id: string;
  user_id: string;
  site_id: string;
  slug: string;
  kind: string;
  release_id: string | null;
  created_at: string;
};

function eventFromRow(row: EventRow): NewAddressEvent {
  return {
    id: row.id,
    userId: row.user_id,
    siteId: row.site_id,
    slug: row.slug,
    kind: normalizeKind(row.kind),
    releaseId: row.release_id ?? "",
    createdAt: row.created_at,
  };
}

export async function listNewAddressEvents(userId: string, sinceIso: string): Promise<NewAddressEvent[]> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const [rows] = await sql<EventRow[]>`
      SELECT id, user_id, site_id, slug, kind, release_id, created_at
        FROM ${sql.identifier(getTable("hosting_address_events"))}
       WHERE user_id = ${userId} AND created_at >= ${sinceIso}
       ORDER BY created_at ASC
    `;
    return rows.map(eventFromRow);
  }
  const events = await readJsonEvents();
  return events
    .filter(event => event.userId === userId && event.createdAt >= sinceIso)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export async function insertNewAddressEvent(input: {
  userId: string;
  siteId: string;
  slug: string;
  kind: NewAddressKind;
  releaseId?: string;
  createdAt?: string;
}): Promise<NewAddressEvent> {
  const event: NewAddressEvent = {
    id: randomUUID(),
    userId: input.userId,
    siteId: input.siteId,
    slug: input.slug,
    kind: input.kind,
    releaseId: input.releaseId ?? "",
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("hosting_address_events"))}
        (id, user_id, site_id, slug, kind, release_id, created_at)
      VALUES (${event.id}, ${event.userId}, ${event.siteId}, ${event.slug}, ${event.kind}, ${event.releaseId}, ${event.createdAt})
    `;
    return event;
  }
  await withJsonLock(async () => {
    const events = await readJsonEvents();
    events.push(event);
    await writeJsonEvents(events);
  });
  return event;
}

export async function attachReleaseToAddressEvent(eventId: string, releaseId: string): Promise<void> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    await sql`
      UPDATE ${sql.identifier(getTable("hosting_address_events"))}
         SET release_id = ${releaseId}
       WHERE id = ${eventId}
    `;
    return;
  }
  await withJsonLock(async () => {
    const events = await readJsonEvents();
    const event = events.find(item => item.id === eventId);
    if (!event) return;
    event.releaseId = releaseId;
    await writeJsonEvents(events);
  });
}

export async function deleteNewAddressEvent(eventId: string): Promise<void> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    await sql`DELETE FROM ${sql.identifier(getTable("hosting_address_events"))} WHERE id = ${eventId}`;
    return;
  }
  await withJsonLock(async () => {
    const events = await readJsonEvents();
    const next = events.filter(event => event.id !== eventId);
    if (next.length !== events.length) await writeJsonEvents(next);
  });
}

export async function deleteNewAddressEventsByRelease(releaseId: string): Promise<void> {
  if (!releaseId) return;
  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    await sql`
      DELETE FROM ${sql.identifier(getTable("hosting_address_events"))}
       WHERE release_id = ${releaseId}
    `;
    return;
  }
  await withJsonLock(async () => {
    const events = await readJsonEvents();
    const next = events.filter(event => event.releaseId !== releaseId);
    if (next.length !== events.length) await writeJsonEvents(next);
  });
}
