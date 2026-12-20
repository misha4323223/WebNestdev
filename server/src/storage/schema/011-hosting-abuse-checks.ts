import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Результаты автопроверки опубликованных сайтов.
 *
 * Одна запись на сайт — последняя проверка (ключ `site_id`). `findings_json` и `sources_json`
 * хранят находки и состояние источников (эвристики, Web Risk, URLhaus, ИИ) в JSON: админке
 * они нужны целиком, а выборкам — только статус, действие и время. Внешнего ключа на `sites`
 * нет: запись проверки должна пережить удаление сайта и остаться в истории для разбора.
 */
export async function addHostingAbuseChecks(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("hosting_abuse_checks")} (
    site_id TEXT NOT NULL PRIMARY KEY,
    release_id TEXT NOT NULL,
    slug TEXT NOT NULL DEFAULT '',
    user_id TEXT NOT NULL DEFAULT '',
    host TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    action TEXT NOT NULL DEFAULT 'none',
    findings_json TEXT NOT NULL DEFAULT '[]',
    sources_json TEXT NOT NULL DEFAULT '{}',
    content_sha256 TEXT NOT NULL DEFAULT '',
    action_note TEXT NOT NULL DEFAULT '',
    checked_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CONSTRAINT hosting_abuse_checks_status_check CHECK (status IN ('clean', 'suspicious', 'blocked', 'error')),
    CONSTRAINT hosting_abuse_checks_action_check CHECK (action IN ('none', 'flagged', 'suspended'))
  )`);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_${ctx.raw("hosting_abuse_checks")}_status ON ${ctx.table("hosting_abuse_checks")} (status, checked_at DESC)`,
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_${ctx.raw("hosting_abuse_checks")}_checked ON ${ctx.table("hosting_abuse_checks")} (checked_at DESC)`,
  );
}

export async function dropHostingAbuseChecks(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("hosting_abuse_checks")}`);
}
