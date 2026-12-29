import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { discardTempFile } from "../storage/temp-file.js";
import { getTable, initializeStorage, isPostgresEnabled, ydbQuery } from "../storage/pg.js";

/**
 * Посетители главной страницы (анонимные метки браузера).
 *
 * PostgreSQL: таблица `landing_visits` (миграция 021). Локально и в тестах — JSON-файл
 * `<data>/landing/visits.json`. Запись одна на `visitorId`: первый заход создаёт её, повторный
 * только обновляет `lastSeenAt`.
 */

const DIR_NAME = "landing";
const FILE_NAME = "visits.json";

export type LandingVisit = {
  visitorId: string;
  firstSeenAt: string;
  lastSeenAt: string;
  /** День первого захода в UTC: `YYYY-MM-DD`. */
  day: string;
  ip: string;
  path: string;
  referrer: string;
  locale: string;
  userAgent: string;
};

export type RecordLandingVisitInput = {
  visitorId: string;
  ip?: string;
  path?: string;
  referrer?: string;
  locale?: string;
  userAgent?: string;
  now?: Date;
};

export type LandingVisitDay = { date: string; count: number };

export type LandingVisitStats = {
  total: number;
  today: number;
  days: number;
  byDay: LandingVisitDay[];
  recent: LandingVisit[];
};

export type LandingVisitQuery = {
  days?: number;
  limit?: number;
  now?: Date;
};

function visitsFile(): string {
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), DIR_NAME, FILE_NAME);
}

const jsonQueues = new Map<string, Promise<unknown>>();

function withJsonLock<T>(action: () => Promise<T>): Promise<T> {
  const key = visitsFile();
  const previous = jsonQueues.get(key) ?? Promise.resolve();
  const next = previous.then(action, action);
  jsonQueues.set(key, next.then(() => undefined, () => undefined));
  return next;
}

export function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function shiftDay(day: string, deltaDays: number): string {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + deltaDays);
  return utcDay(date);
}

function normalizeVisit(value: unknown): LandingVisit | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<LandingVisit>;
  if (typeof item.visitorId !== "string" || !item.visitorId) return null;
  if (typeof item.firstSeenAt !== "string" || !item.firstSeenAt) return null;
  return {
    visitorId: item.visitorId,
    firstSeenAt: item.firstSeenAt,
    lastSeenAt: typeof item.lastSeenAt === "string" && item.lastSeenAt ? item.lastSeenAt : item.firstSeenAt,
    day: typeof item.day === "string" && item.day ? item.day : item.firstSeenAt.slice(0, 10),
    ip: typeof item.ip === "string" ? item.ip : "",
    path: typeof item.path === "string" && item.path ? item.path : "/",
    referrer: typeof item.referrer === "string" ? item.referrer : "",
    locale: typeof item.locale === "string" ? item.locale : "",
    userAgent: typeof item.userAgent === "string" ? item.userAgent : "",
  };
}

async function readJsonVisits(): Promise<LandingVisit[]> {
  try {
    const parsed = JSON.parse(await readFile(visitsFile(), "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeVisit).filter((row): row is LandingVisit => row !== null);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    console.warn("[landing] не удалось прочитать файл посетителей", error);
    return [];
  }
}

async function writeJsonVisits(visits: LandingVisit[]): Promise<void> {
  const file = visitsFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(visits, null, 2), { encoding: "utf8", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await discardTempFile(temp);
    throw error;
  }
}

type VisitRow = {
  visitor_id: string;
  first_seen_at: string;
  last_seen_at: string;
  day: string;
  ip: string;
  path: string;
  referrer: string;
  locale: string;
  user_agent: string;
};

function visitFromRow(row: VisitRow): LandingVisit {
  return {
    visitorId: row.visitor_id,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    day: row.day,
    ip: row.ip ?? "",
    path: row.path || "/",
    referrer: row.referrer ?? "",
    locale: row.locale ?? "",
    userAgent: row.user_agent ?? "",
  };
}

function fillDays(counts: Map<string, number>, days: number, today: string): LandingVisitDay[] {
  const result: LandingVisitDay[] = [];
  for (let offset = days - 1; offset >= 0; offset--) {
    const date = shiftDay(today, -offset);
    result.push({ date, count: counts.get(date) ?? 0 });
  }
  return result;
}

/** Создаёт запись о первом заходе; повторный заход с тем же id только обновляет время. */
export async function recordLandingVisit(
  input: RecordLandingVisitInput,
): Promise<{ visit: LandingVisit; created: boolean }> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const visit: LandingVisit = {
    visitorId: input.visitorId,
    firstSeenAt: nowIso,
    lastSeenAt: nowIso,
    day: utcDay(now),
    ip: (input.ip ?? "").slice(0, 100),
    path: (input.path || "/").slice(0, 200),
    referrer: (input.referrer ?? "").slice(0, 500),
    locale: (input.locale ?? "").slice(0, 10),
    userAgent: (input.userAgent ?? "").slice(0, 300),
  };
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = ydbQuery().identifier(getTable("landing_visits"));
    let created = false;
    let saved = visit;
    await ydbQuery().transaction({}, async tx => {
      const [rows] = await tx<VisitRow[]>`
        SELECT visitor_id, first_seen_at, last_seen_at, day, ip, path, referrer, locale, user_agent
          FROM ${table}
         WHERE visitor_id = ${visit.visitorId}
         LIMIT 1
      `;
      const existing = rows?.[0];
      if (existing) {
        const [updated] = await tx<VisitRow[]>`
          UPDATE ${table}
             SET last_seen_at = ${nowIso}
           WHERE visitor_id = ${visit.visitorId}
           RETURNING visitor_id, first_seen_at, last_seen_at, day, ip, path, referrer, locale, user_agent
        `;
        saved = updated?.[0] ? visitFromRow(updated[0]) : visitFromRow(existing);
        return;
      }
      created = true;
      await tx`
        INSERT INTO ${table}
          (visitor_id, first_seen_at, last_seen_at, day, ip, path, referrer, locale, user_agent)
        VALUES (${visit.visitorId}, ${visit.firstSeenAt}, ${visit.lastSeenAt}, ${visit.day},
                ${visit.ip}, ${visit.path}, ${visit.referrer}, ${visit.locale}, ${visit.userAgent})
      `;
    });
    return { visit: saved, created };
  }

  return withJsonLock(async () => {
    const visits = await readJsonVisits();
    const index = visits.findIndex(row => row.visitorId === visit.visitorId);
    if (index >= 0) {
      const existing = visits[index]!;
      const updated: LandingVisit = { ...existing, lastSeenAt: nowIso };
      visits[index] = updated;
      await writeJsonVisits(visits);
      return { visit: updated, created: false };
    }
    visits.push(visit);
    await writeJsonVisits(visits);
    return { visit, created: true };
  });
}

/** Счётчики для удалённой админки: всего, сегодня, по дням окна и последние заходы. */
export async function landingVisitStats(query: LandingVisitQuery = {}): Promise<LandingVisitStats> {
  const days = Math.max(1, Math.min(90, Math.trunc(query.days ?? 30)));
  const limit = Math.max(1, Math.min(200, Math.trunc(query.limit ?? 50)));
  const today = utcDay(query.now ?? new Date());
  const fromDay = shiftDay(today, -(days - 1));

  if (isPostgresEnabled()) {
    await initializeStorage();
    const sql = ydbQuery();
    const table = sql.identifier(getTable("landing_visits"));
    const [totalRows] = await sql<Array<{ total: number | string | bigint }>>`
      SELECT count(*) AS total FROM ${table}
    `;
    const [dayRows] = await sql<Array<{ day: string; total: number | string | bigint }>>`
      SELECT day, count(*) AS total
        FROM ${table}
       WHERE day >= ${fromDay}
       GROUP BY day
    `;
    const [recentRows] = await sql<VisitRow[]>`
      SELECT visitor_id, first_seen_at, last_seen_at, day, ip, path, referrer, locale, user_agent
        FROM ${table}
       ORDER BY first_seen_at DESC
       LIMIT ${limit}
    `;
    const counts = new Map<string, number>();
    for (const row of dayRows ?? []) counts.set(row.day, Number(row.total ?? 0));
    const byDay = fillDays(counts, days, today);
    return {
      total: Number(totalRows?.[0]?.total ?? 0),
      today: counts.get(today) ?? 0,
      days,
      byDay,
      recent: (recentRows ?? []).map(visitFromRow),
    };
  }

  const visits = await readJsonVisits();
  const counts = new Map<string, number>();
  for (const visit of visits) {
    if (visit.day >= fromDay && visit.day <= today) {
      counts.set(visit.day, (counts.get(visit.day) ?? 0) + 1);
    }
  }
  const recent = [...visits]
    .sort((left, right) => right.firstSeenAt.localeCompare(left.firstSeenAt))
    .slice(0, limit);
  return {
    total: visits.length,
    today: counts.get(today) ?? 0,
    days,
    byDay: fillDays(counts, days, today),
    recent,
  };
}
