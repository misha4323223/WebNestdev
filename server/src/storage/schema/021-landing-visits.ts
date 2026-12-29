import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Посетители главной страницы: одна строка на устройство (анонимный id из браузера).
 *
 * `day` — день первого захода в UTC, по нему считаются счётчики и разбивка по дням.
 * Повторный заход с той же меткой только обновляет `last_seen_at`: уведомление и запись
 * создаются один раз на посетителя.
 */
export async function addLandingVisits(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("landing_visits")} (
    visitor_id TEXT NOT NULL PRIMARY KEY,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    day TEXT NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    path TEXT NOT NULL DEFAULT '/',
    referrer TEXT NOT NULL DEFAULT '',
    locale TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT ''
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("landing_visits")}_day ON ${ctx.table("landing_visits")} (day)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("landing_visits")}_first ON ${ctx.table("landing_visits")} (first_seen_at DESC)`);
}

export async function dropLandingVisits(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("landing_visits")}`);
}
