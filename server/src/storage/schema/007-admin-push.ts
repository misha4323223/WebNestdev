import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Подписки админ-приложения на Expo Push.
 *
 * Токен — первичный ключ: Expo-адрес принадлежит одному устройству. `device_id` уникален, чтобы
 * смена токена на том же устройстве обновляла ту же строку, а не плодила дубли.
 */
export async function addAdminPush(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("admin_push_subscriptions")} (
    token TEXT NOT NULL PRIMARY KEY,
    admin_id TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT 'android',
    device_id TEXT NOT NULL,
    device_name TEXT NOT NULL DEFAULT '',
    app_version TEXT NOT NULL DEFAULT '',
    topics TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '',
    disabled BOOLEAN NOT NULL DEFAULT false
  )`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${ctx.raw("admin_push_subscriptions")}_device ON ${ctx.table("admin_push_subscriptions")} (device_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("admin_push_subscriptions")}_admin ON ${ctx.table("admin_push_subscriptions")} (admin_id)`);
}

export async function dropAdminPush(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("admin_push_subscriptions")}`);
}
