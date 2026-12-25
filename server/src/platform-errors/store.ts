import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { getTable, isPostgresEnabled, ydbQuery } from "../storage/ydb.js";
import { discardTempFile } from "../storage/temp-file.js";
import {
  isPlatformErrorArea,
  isPlatformErrorSeverity,
  isPlatformErrorSource,
  isPlatformErrorStatus,
  PLATFORM_ERROR_AREAS,
  PLATFORM_ERROR_SEVERITIES,
  PLATFORM_ERROR_SOURCES,
  PLATFORM_ERROR_STATUSES,
  type PlatformErrorArea,
  type PlatformErrorDetail,
  type PlatformErrorItem,
  type PlatformErrorListQuery,
  type PlatformErrorListResult,
  type PlatformErrorOccurrence,
  type PlatformErrorSeverity,
  type PlatformErrorSort,
  type PlatformErrorSource,
  type PlatformErrorStatus,
  type PlatformErrorStatusFilter,
  type PlatformErrorSummary,
} from "./types.js";

/**
 * Хранилище внутреннего канала ошибок платформы.
 *
 * В PostgreSQL — две таблицы: группы `platform_errors` (одна на отпечаток) и случаи
 * `platform_error_occurrences`. Локально и в тестах — JSON `admin/platform-errors.json`.
 * Запись лучшего усилия по смыслу: сервис ловит ошибки хранилища и не ломает запуск агента.
 */

export type PlatformErrorEntryInput = {
  id: string;
  fingerprint: string;
  title: string;
  area: PlatformErrorArea;
  severity: PlatformErrorSeverity;
  tool: string;
  expected: string;
  actual: string;
  workaround: string;
  source: PlatformErrorSource;
  userId: string;
  actorId: string;
  projectId: string;
  conversationId: string;
  runId: string;
  now: string;
};

export type PlatformErrorRecordResult = {
  id: string;
  created: boolean;
  reopened: boolean;
  occurrences: number;
  status: PlatformErrorStatus;
};

const MAX_DETAIL_OCCURRENCES = 100;
const MAX_PAGE_SIZE = 200;
const MAX_SEARCH_CHARS = 120;

type StoredPlatformError = PlatformErrorItem & { fingerprint: string };
type JsonState = { errors: StoredPlatformError[]; occurrences: PlatformErrorOccurrence[] };

let fileQueue: Promise<unknown> = Promise.resolve();

function withFileLock<T>(task: () => Promise<T>): Promise<T> {
  const result = fileQueue.then(task, task);
  fileQueue = result.then(() => undefined, () => undefined);
  return result;
}

function dataRoot() {
  return process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev");
}

function platformErrorsFile() {
  return path.join(dataRoot(), "admin", "platform-errors.json");
}

async function readJsonState(): Promise<JsonState> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(platformErrorsFile(), "utf8"));
  } catch {
    return { errors: [], occurrences: [] };
  }
  if (!parsed || typeof parsed !== "object") return { errors: [], occurrences: [] };
  const record = parsed as { errors?: unknown; occurrences?: unknown };
  const errors = Array.isArray(record.errors)
    ? record.errors.filter((item): item is StoredPlatformError => Boolean(item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"))
    : [];
  const occurrences = Array.isArray(record.occurrences)
    ? record.occurrences.filter((item): item is PlatformErrorOccurrence => Boolean(item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"))
    : [];
  return { errors, occurrences };
}

async function writeJsonState(state: JsonState): Promise<void> {
  const file = platformErrorsFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await discardTempFile(temp);
    throw error;
  }
}

function errorsTable() {
  return ydbQuery().identifier(getTable("platform_errors"));
}

function occurrencesTable() {
  return ydbQuery().identifier(getTable("platform_error_occurrences"));
}

type ErrorRow = {
  id: string;
  title: string;
  area: string;
  severity: string;
  status: string;
  tool: string;
  source: string;
  expected: string;
  actual: string;
  workaround: string;
  admin_note: string;
  occurrences: number | string;
  first_seen_at: string;
  last_seen_at: string;
  updated_at: string;
  resolved_at: string;
  last_user_id: string;
  last_project_id: string;
  last_conversation_id: string;
  last_run_id: string;
  affected_users?: number | string | null;
  affected_projects?: number | string | null;
  total_count?: number | string | null;
};

type OccurrenceRow = {
  id: string;
  error_id: string;
  at: string;
  user_id: string;
  actor_id: string;
  project_id: string;
  conversation_id: string;
  run_id: string;
  tool: string;
  source: string;
  severity: string;
  message: string;
  workaround: string;
};

function integer(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function areaOf(value: unknown): PlatformErrorArea {
  return isPlatformErrorArea(value) ? value : "other";
}

function severityOf(value: unknown): PlatformErrorSeverity {
  return isPlatformErrorSeverity(value) ? value : "degraded";
}

function statusOf(value: unknown): PlatformErrorStatus {
  return isPlatformErrorStatus(value) ? value : "open";
}

function sourceOf(value: unknown): PlatformErrorSource {
  return isPlatformErrorSource(value) ? value : "agent";
}

function rowToItem(row: ErrorRow): PlatformErrorItem {
  return {
    id: row.id,
    title: row.title ?? "",
    area: areaOf(row.area),
    severity: severityOf(row.severity),
    status: statusOf(row.status),
    tool: row.tool ?? "",
    source: sourceOf(row.source),
    expected: row.expected ?? "",
    actual: row.actual ?? "",
    workaround: row.workaround ?? "",
    adminNote: row.admin_note ?? "",
    occurrences: integer(row.occurrences),
    affectedUsers: integer(row.affected_users),
    affectedProjects: integer(row.affected_projects),
    firstSeenAt: row.first_seen_at ?? "",
    lastSeenAt: row.last_seen_at ?? "",
    updatedAt: row.updated_at ?? "",
    resolvedAt: row.resolved_at ?? "",
    lastUserId: row.last_user_id ?? "",
    lastProjectId: row.last_project_id ?? "",
    lastConversationId: row.last_conversation_id ?? "",
    lastRunId: row.last_run_id ?? "",
  };
}

function rowToOccurrence(row: OccurrenceRow): PlatformErrorOccurrence {
  return {
    id: row.id,
    errorId: row.error_id,
    at: row.at ?? "",
    userId: row.user_id ?? "",
    actorId: row.actor_id ?? "",
    projectId: row.project_id ?? "",
    conversationId: row.conversation_id ?? "",
    runId: row.run_id ?? "",
    tool: row.tool ?? "",
    source: sourceOf(row.source),
    severity: severityOf(row.severity),
    message: row.message ?? "",
    workaround: row.workaround ?? "",
  };
}

function publicItem(item: StoredPlatformError): PlatformErrorItem {
  const { fingerprint: _fingerprint, ...rest } = item;
  return rest;
}

function severityRank(value: PlatformErrorSeverity): number {
  if (value === "blocker") return 3;
  if (value === "degraded") return 2;
  return 1;
}

function higherSeverity(left: PlatformErrorSeverity, right: PlatformErrorSeverity): PlatformErrorSeverity {
  return severityRank(right) > severityRank(left) ? right : left;
}

function normalizedLimit(value: number | undefined): number {
  const n = Number.isFinite(value) ? Math.floor(value as number) : 50;
  return Math.max(1, Math.min(MAX_PAGE_SIZE, n));
}

function normalizedOffset(value: number | undefined): number {
  const n = Number.isFinite(value) ? Math.floor(value as number) : 0;
  return Math.max(0, n);
}

function normalizeStatusFilter(value: PlatformErrorStatusFilter | undefined): PlatformErrorStatusFilter {
  if (typeof value === "string" && (["active", "all", ...PLATFORM_ERROR_STATUSES] as readonly string[]).includes(value)) {
    return value as PlatformErrorStatusFilter;
  }
  return "active";
}

function normalizeSort(value: PlatformErrorSort | undefined): PlatformErrorSort {
  return value === "occurrences" || value === "first_seen" ? value : "last_seen";
}

function sinceIso(days: number | undefined): string | null {
  if (!Number.isFinite(days) || (days ?? 0) <= 0) return null;
  const bounded = Math.min(365, Math.floor(days as number));
  return new Date(Date.now() - bounded * 24 * 60 * 60 * 1000).toISOString();
}

function matchesSearch(item: PlatformErrorItem, search: string): boolean {
  if (!search) return true;
  const needle = search.toLowerCase();
  return [item.title, item.actual, item.tool, item.expected, item.workaround].some(value => value.toLowerCase().includes(needle));
}

function matchesStatus(item: PlatformErrorItem, status: PlatformErrorStatusFilter): boolean {
  if (status === "all") return true;
  if (status === "active") return item.status === "open" || item.status === "in_progress";
  return item.status === status;
}

function summaryOf(items: PlatformErrorItem[], occurrences: PlatformErrorOccurrence[]): PlatformErrorSummary {
  const counts: Record<PlatformErrorStatus, number> = { open: 0, in_progress: 0, resolved: 0, ignored: 0 };
  for (const item of items) counts[item.status] += 1;
  const users = new Set(occurrences.map(item => item.userId).filter(Boolean));
  return {
    total: items.length,
    open: counts.open,
    inProgress: counts.in_progress,
    resolved: counts.resolved,
    ignored: counts.ignored,
    active: counts.open + counts.in_progress,
    affectedUsers: users.size,
    autoCaptured: items.filter(item => item.source === "auto").length,
  };
}

/**
 * Записывает отчёт: создаёт группу или добавляет случай к существующей группе с тем же
 * отпечатком. Исправленная ошибка при новом случае открывается снова; игнорируемая остаётся
 * игнорируемой, чтобы не поднимать шум по известному не-багу.
 */
export async function recordPlatformError(input: PlatformErrorEntryInput): Promise<PlatformErrorRecordResult> {
  const occurrenceId = randomUUID();

  if (isPostgresEnabled()) {
    let result: PlatformErrorRecordResult = {
      id: input.id,
      created: true,
      reopened: false,
      occurrences: 1,
      status: "open",
    };
    await ydbQuery().transaction({}, async tx => {
      type GroupRow = { id: string; status: string; occurrences: number | string };
      const [existingRows] = await tx<GroupRow[]>`
        SELECT id, status, occurrences
        FROM ${errorsTable()}
        WHERE fingerprint = ${input.fingerprint}
        FOR UPDATE
      `;
      let group: GroupRow | undefined = existingRows?.[0];
      let created = false;
      let reopened = false;

      if (!group) {
        const [insertedRows] = await tx<GroupRow[]>`
          INSERT INTO ${errorsTable()}
            (id, fingerprint, title, area, severity, status, tool, expected, actual, workaround, source,
             occurrences, first_seen_at, last_seen_at, last_user_id, last_project_id, last_conversation_id,
             last_run_id, admin_note, updated_at, resolved_at)
          VALUES
            (${input.id}, ${input.fingerprint}, ${input.title}, ${input.area}, ${input.severity}, 'open',
             ${input.tool}, ${input.expected}, ${input.actual}, ${input.workaround}, ${input.source},
             1, ${input.now}, ${input.now}, ${input.userId}, ${input.projectId}, ${input.conversationId},
             ${input.runId}, '', ${input.now}, '')
          ON CONFLICT (fingerprint) DO NOTHING
          RETURNING id, status, occurrences
        `;
        if (insertedRows?.[0]) {
          group = insertedRows[0];
          created = true;
        } else {
          const [racedRows] = await tx<GroupRow[]>`
            SELECT id, status, occurrences
            FROM ${errorsTable()}
            WHERE fingerprint = ${input.fingerprint}
            FOR UPDATE
          `;
          group = racedRows?.[0];
          if (!group) throw new Error("platform error group is missing after insert conflict");
        }
      }

      if (!created) {
        reopened = group.status === "resolved";
        const nextStatus: PlatformErrorStatus = reopened ? "open" : statusOf(group.status);
        const [updatedRows] = await tx<GroupRow[]>`
          UPDATE ${errorsTable()}
          SET occurrences = occurrences + 1,
              status = ${nextStatus},
              resolved_at = CASE WHEN ${reopened} THEN '' ELSE resolved_at END,
              actual = ${input.actual},
              workaround = CASE WHEN ${input.workaround !== ""} THEN ${input.workaround} ELSE workaround END,
              tool = CASE WHEN ${input.tool !== ""} THEN ${input.tool} ELSE tool END,
              source = CASE WHEN source = 'agent' OR ${input.source === "agent"} THEN 'agent' ELSE 'auto' END,
              severity = CASE
                WHEN ${severityRank(input.severity)} > CASE severity WHEN 'blocker' THEN 3 WHEN 'degraded' THEN 2 ELSE 1 END
                THEN ${input.severity}
                ELSE severity
              END,
              last_seen_at = ${input.now},
              updated_at = ${input.now},
              last_user_id = ${input.userId},
              last_project_id = ${input.projectId},
              last_conversation_id = ${input.conversationId},
              last_run_id = ${input.runId}
          WHERE id = ${group.id}
          RETURNING id, status, occurrences
        `;
        group = updatedRows?.[0] ?? group;
      }

      await tx`
        INSERT INTO ${occurrencesTable()}
          (id, error_id, at, user_id, actor_id, project_id, conversation_id, run_id, tool, message, workaround, source, severity)
        VALUES
          (${occurrenceId}, ${group.id}, ${input.now}, ${input.userId}, ${input.actorId}, ${input.projectId},
           ${input.conversationId}, ${input.runId}, ${input.tool}, ${input.actual}, ${input.workaround},
           ${input.source}, ${input.severity})
      `;
      result = {
        id: group.id,
        created,
        reopened,
        occurrences: integer(group.occurrences),
        status: statusOf(group.status),
      };
    });
    return result;
  }

  return withFileLock(async () => {
    const state = await readJsonState();
    const index = state.errors.findIndex(item => item.fingerprint === input.fingerprint);
    const existing = index >= 0 ? state.errors[index] : undefined;
    const occurrence: PlatformErrorOccurrence = {
      id: occurrenceId,
      errorId: existing?.id ?? input.id,
      at: input.now,
      userId: input.userId,
      actorId: input.actorId,
      projectId: input.projectId,
      conversationId: input.conversationId,
      runId: input.runId,
      tool: input.tool,
      source: input.source,
      severity: input.severity,
      message: input.actual,
      workaround: input.workaround,
    };
    state.occurrences.push(occurrence);
    const errorId = occurrence.errorId;
    const related = state.occurrences.filter(item => item.errorId === errorId);
    const affectedUsers = new Set(related.map(item => item.userId).filter(Boolean)).size;
    const affectedProjects = new Set(related.map(item => item.projectId).filter(Boolean)).size;

    if (existing) {
      const reopened = existing.status === "resolved";
      const status: PlatformErrorStatus = reopened ? "open" : existing.status;
      const updated: StoredPlatformError = {
        ...existing,
        occurrences: existing.occurrences + 1,
        status,
        resolvedAt: reopened ? "" : existing.resolvedAt,
        actual: input.actual,
        workaround: input.workaround || existing.workaround,
        tool: input.tool || existing.tool,
        source: existing.source === "agent" || input.source === "agent" ? "agent" : "auto",
        severity: higherSeverity(existing.severity, input.severity),
        lastSeenAt: input.now,
        updatedAt: input.now,
        lastUserId: input.userId,
        lastProjectId: input.projectId,
        lastConversationId: input.conversationId,
        lastRunId: input.runId,
        affectedUsers,
        affectedProjects,
      };
      state.errors[index] = updated;
      await writeJsonState(state);
      return { id: updated.id, created: false, reopened, occurrences: updated.occurrences, status };
    }

    const created: StoredPlatformError = {
      id: input.id,
      fingerprint: input.fingerprint,
      title: input.title,
      area: input.area,
      severity: input.severity,
      status: "open",
      tool: input.tool,
      source: input.source,
      expected: input.expected,
      actual: input.actual,
      workaround: input.workaround,
      adminNote: "",
      occurrences: 1,
      affectedUsers,
      affectedProjects,
      firstSeenAt: input.now,
      lastSeenAt: input.now,
      updatedAt: input.now,
      resolvedAt: "",
      lastUserId: input.userId,
      lastProjectId: input.projectId,
      lastConversationId: input.conversationId,
      lastRunId: input.runId,
    };
    state.errors.push(created);
    await writeJsonState(state);
    return { id: created.id, created: true, reopened: false, occurrences: 1, status: "open" };
  });
}

const ITEM_COLUMNS = `
  e.id, e.title, e.area, e.severity, e.status, e.tool, e.source, e.expected, e.actual,
  e.workaround, e.admin_note, e.occurrences, e.first_seen_at, e.last_seen_at, e.updated_at,
  e.resolved_at, e.last_user_id, e.last_project_id, e.last_conversation_id, e.last_run_id
`;

async function pgSummary(): Promise<PlatformErrorSummary> {
  const [statusRows] = await ydbQuery()<Array<{ status: string; count: number | string }>>`
    SELECT status, COUNT(*) AS count FROM ${errorsTable()} GROUP BY status
  `;
  const [autoRows] = await ydbQuery()<Array<{ count: number | string }>>`
    SELECT COUNT(*) AS count FROM ${errorsTable()} WHERE source = 'auto'
  `;
  const [userRows] = await ydbQuery()<Array<{ count: number | string }>>`
    SELECT COUNT(DISTINCT user_id) AS count FROM ${occurrencesTable()} WHERE user_id <> ''
  `;
  const counts: Record<PlatformErrorStatus, number> = { open: 0, in_progress: 0, resolved: 0, ignored: 0 };
  for (const row of statusRows ?? []) {
    if (isPlatformErrorStatus(row.status)) counts[row.status] += integer(row.count);
  }
  return {
    total: counts.open + counts.in_progress + counts.resolved + counts.ignored,
    open: counts.open,
    inProgress: counts.in_progress,
    resolved: counts.resolved,
    ignored: counts.ignored,
    active: counts.open + counts.in_progress,
    affectedUsers: integer(userRows?.[0]?.count),
    autoCaptured: integer(autoRows?.[0]?.count),
  };
}

async function pgItem(id: string): Promise<PlatformErrorItem | null> {
  const [rows] = await ydbQuery()<ErrorRow[]>`
    SELECT ${ITEM_COLUMNS},
      (SELECT COUNT(DISTINCT o.user_id) FROM ${occurrencesTable()} o WHERE o.error_id = e.id AND o.user_id <> '') AS affected_users,
      (SELECT COUNT(DISTINCT o.project_id) FROM ${occurrencesTable()} o WHERE o.error_id = e.id AND o.project_id <> '') AS affected_projects
    FROM ${errorsTable()} e
    WHERE e.id = ${id}
    LIMIT 1
  `;
  return rows?.[0] ? rowToItem(rows[0]) : null;
}

export async function listPlatformErrors(query: PlatformErrorListQuery = {}): Promise<PlatformErrorListResult> {
  const status = normalizeStatusFilter(query.status);
  const area = isPlatformErrorArea(query.area) ? query.area : undefined;
  const source = isPlatformErrorSource(query.source) ? query.source : undefined;
  const search = typeof query.query === "string" ? query.query.trim().slice(0, MAX_SEARCH_CHARS) : "";
  const sort = normalizeSort(query.sort);
  const limit = normalizedLimit(query.limit);
  const offset = normalizedOffset(query.offset);
  const since = sinceIso(query.days);

  if (isPostgresEnabled()) {
    const searchParam = search || null;
    const [rows] = await ydbQuery()<ErrorRow[]>`
      SELECT ${ITEM_COLUMNS},
        (SELECT COUNT(DISTINCT o.user_id) FROM ${occurrencesTable()} o WHERE o.error_id = e.id AND o.user_id <> '') AS affected_users,
        (SELECT COUNT(DISTINCT o.project_id) FROM ${occurrencesTable()} o WHERE o.error_id = e.id AND o.project_id <> '') AS affected_projects,
        COUNT(*) OVER() AS total_count
      FROM ${errorsTable()} e
      WHERE (${status}::text = 'all'
             OR (${status}::text = 'active' AND e.status IN ('open', 'in_progress'))
             OR e.status = ${status})
        AND (${area ?? null}::text IS NULL OR e.area = ${area ?? null})
        AND (${source ?? null}::text IS NULL OR e.source = ${source ?? null})
        AND (${since}::text IS NULL OR e.last_seen_at >= ${since})
        AND (${searchParam}::text IS NULL
             OR POSITION(LOWER(${searchParam}::text) IN LOWER(e.title)) > 0
             OR POSITION(LOWER(${searchParam}::text) IN LOWER(e.actual)) > 0
             OR POSITION(LOWER(${searchParam}::text) IN LOWER(e.tool)) > 0
             OR POSITION(LOWER(${searchParam}::text) IN LOWER(e.expected)) > 0)
      ORDER BY
        CASE WHEN ${sort} = 'occurrences' THEN e.occurrences ELSE 0 END DESC,
        CASE WHEN ${sort} = 'first_seen' THEN e.first_seen_at ELSE '' END DESC,
        e.last_seen_at DESC
      LIMIT ${limit} OFFSET ${offset}
    `;
    let total = rows?.[0] ? integer(rows[0].total_count) : 0;
    if (!rows?.length && offset > 0) {
      const [countRows] = await ydbQuery()<Array<{ total: number | string }>>`
        SELECT COUNT(*) AS total
        FROM ${errorsTable()} e
        WHERE (${status}::text = 'all'
               OR (${status}::text = 'active' AND e.status IN ('open', 'in_progress'))
               OR e.status = ${status})
          AND (${area ?? null}::text IS NULL OR e.area = ${area ?? null})
          AND (${source ?? null}::text IS NULL OR e.source = ${source ?? null})
          AND (${since}::text IS NULL OR e.last_seen_at >= ${since})
          AND (${searchParam}::text IS NULL
               OR POSITION(LOWER(${searchParam}::text) IN LOWER(e.title)) > 0
               OR POSITION(LOWER(${searchParam}::text) IN LOWER(e.actual)) > 0
               OR POSITION(LOWER(${searchParam}::text) IN LOWER(e.tool)) > 0
               OR POSITION(LOWER(${searchParam}::text) IN LOWER(e.expected)) > 0)
      `;
      total = integer(countRows?.[0]?.total);
    }
    return {
      items: (rows ?? []).map(rowToItem),
      total,
      limit,
      offset,
      summary: await pgSummary(),
    };
  }

  const state = await readJsonState();
  const allItems = state.errors.map(publicItem);
  const filtered = allItems.filter(item =>
    matchesStatus(item, status) &&
    (!area || item.area === area) &&
    (!source || item.source === source) &&
    (!since || item.lastSeenAt >= since) &&
    matchesSearch(item, search),
  );
  const sorted = [...filtered].sort((left, right) => {
    if (sort === "occurrences" && right.occurrences !== left.occurrences) return right.occurrences - left.occurrences;
    if (sort === "first_seen" && right.firstSeenAt !== left.firstSeenAt) return right.firstSeenAt.localeCompare(left.firstSeenAt);
    return right.lastSeenAt.localeCompare(left.lastSeenAt);
  });
  return {
    items: sorted.slice(offset, offset + limit),
    total: sorted.length,
    limit,
    offset,
    summary: summaryOf(allItems, state.occurrences),
  };
}

export async function getPlatformError(id: string): Promise<PlatformErrorDetail | null> {
  const wanted = id.trim();
  if (!wanted) return null;
  if (isPostgresEnabled()) {
    const item = await pgItem(wanted);
    if (!item) return null;
    const [rows] = await ydbQuery()<OccurrenceRow[]>`
      SELECT id, error_id, at, user_id, actor_id, project_id, conversation_id, run_id, tool, source, severity, message, workaround
      FROM ${occurrencesTable()}
      WHERE error_id = ${wanted}
      ORDER BY at DESC, id DESC
      LIMIT ${MAX_DETAIL_OCCURRENCES}
    `;
    return {
      item,
      occurrences: (rows ?? []).map(rowToOccurrence),
      occurrencesTotal: item.occurrences,
    };
  }

  const state = await readJsonState();
  const stored = state.errors.find(item => item.id === wanted);
  if (!stored) return null;
  const occurrences = state.occurrences
    .filter(item => item.errorId === wanted)
    .sort((left, right) => right.at.localeCompare(left.at) || right.id.localeCompare(left.id));
  return {
    item: publicItem(stored),
    occurrences: occurrences.slice(0, MAX_DETAIL_OCCURRENCES),
    occurrencesTotal: stored.occurrences,
  };
}

export async function updatePlatformError(
  id: string,
  patch: { status: PlatformErrorStatus; note?: string; now?: Date },
): Promise<PlatformErrorDetail | null> {
  const wanted = id.trim();
  if (!wanted) return null;
  const nowIso = (patch.now ?? new Date()).toISOString();
  const note = patch.note === undefined ? undefined : patch.note.trim().slice(0, 1000);

  if (isPostgresEnabled()) {
    const existing = await pgItem(wanted);
    if (!existing) return null;
    const nextNote = note === undefined ? existing.adminNote : note;
    const resolvedAt = patch.status === "resolved"
      ? (existing.status === "resolved" && existing.resolvedAt ? existing.resolvedAt : nowIso)
      : "";
    await ydbQuery()`
      UPDATE ${errorsTable()}
      SET status = ${patch.status},
          admin_note = ${nextNote},
          resolved_at = ${resolvedAt},
          updated_at = ${nowIso}
      WHERE id = ${wanted}
    `;
    return getPlatformError(wanted);
  }

  return withFileLock(async () => {
    const state = await readJsonState();
    const index = state.errors.findIndex(item => item.id === wanted);
    if (index < 0) return null;
    const existing = state.errors[index]!;
    const nextNote = note === undefined ? existing.adminNote : note;
    const resolvedAt = patch.status === "resolved"
      ? (existing.status === "resolved" && existing.resolvedAt ? existing.resolvedAt : nowIso)
      : "";
    const updated: StoredPlatformError = {
      ...existing,
      status: patch.status,
      adminNote: nextNote,
      resolvedAt,
      updatedAt: nowIso,
    };
    state.errors[index] = updated;
    await writeJsonState(state);
    const occurrences = state.occurrences
      .filter(item => item.errorId === wanted)
      .sort((left, right) => right.at.localeCompare(left.at) || right.id.localeCompare(left.id));
    return {
      item: publicItem(updated),
      occurrences: occurrences.slice(0, MAX_DETAIL_OCCURRENCES),
      occurrencesTotal: updated.occurrences,
    };
  });
}

/** Экспорт для тестов и подсказок: какие значения допустимы в фильтрах. */
export const PLATFORM_ERROR_STORE_CATALOG = {
  areas: PLATFORM_ERROR_AREAS,
  severities: PLATFORM_ERROR_SEVERITIES,
  statuses: PLATFORM_ERROR_STATUSES,
  sources: PLATFORM_ERROR_SOURCES,
};
