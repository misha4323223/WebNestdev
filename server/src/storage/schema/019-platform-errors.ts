import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Внутренний канал ошибок платформы.
 *
 * `platform_errors` — группа одинаковых ошибок (отпечаток уникален), её статус в админке и
 * счётчик повторов. `platform_error_occurrences` — каждый случай с пользователем, проектом,
 * разговором и запуском, чтобы админ видел, кого затронуло и где воспроизвести.
 */
export async function addPlatformErrors(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("platform_errors")} (
    id TEXT NOT NULL PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    area TEXT NOT NULL DEFAULT 'other',
    severity TEXT NOT NULL DEFAULT 'degraded',
    status TEXT NOT NULL DEFAULT 'open',
    tool TEXT NOT NULL DEFAULT '',
    expected TEXT NOT NULL DEFAULT '',
    actual TEXT NOT NULL DEFAULT '',
    workaround TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'agent',
    occurrences INTEGER NOT NULL DEFAULT 0,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    last_user_id TEXT NOT NULL DEFAULT '',
    last_project_id TEXT NOT NULL DEFAULT '',
    last_conversation_id TEXT NOT NULL DEFAULT '',
    last_run_id TEXT NOT NULL DEFAULT '',
    admin_note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    resolved_at TEXT NOT NULL DEFAULT ''
  )`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${ctx.raw("platform_errors")}_fingerprint ON ${ctx.table("platform_errors")} (fingerprint)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("platform_errors")}_status ON ${ctx.table("platform_errors")} (status, last_seen_at)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("platform_errors")}_area ON ${ctx.table("platform_errors")} (area, last_seen_at)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("platform_errors")}_last_seen ON ${ctx.table("platform_errors")} (last_seen_at)`);

  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("platform_error_occurrences")} (
    id TEXT NOT NULL PRIMARY KEY,
    error_id TEXT NOT NULL,
    at TEXT NOT NULL,
    user_id TEXT NOT NULL DEFAULT '',
    actor_id TEXT NOT NULL DEFAULT '',
    project_id TEXT NOT NULL DEFAULT '',
    conversation_id TEXT NOT NULL DEFAULT '',
    run_id TEXT NOT NULL DEFAULT '',
    tool TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL DEFAULT '',
    workaround TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'agent',
    severity TEXT NOT NULL DEFAULT 'degraded'
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("platform_error_occurrences")}_error ON ${ctx.table("platform_error_occurrences")} (error_id, at)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("platform_error_occurrences")}_at ON ${ctx.table("platform_error_occurrences")} (at)`);
}

export async function dropPlatformErrors(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("platform_error_occurrences")}`);
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("platform_errors")}`);
}
