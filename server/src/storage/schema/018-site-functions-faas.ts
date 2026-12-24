import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Привязки serverless-функций сайтов к Yandex Cloud Functions.
 *
 * `site_functions` — одна облачная функция на сайт (`wnd-site-<siteId>`).
 * `site_release_deployments` — какая версия облачной функции и какой пакет в бакете
 * относятся к релизу сайта. Дверь вызывает функцию по точному тегу релиза, поэтому
 * публикация нового релиза не меняет работающий старый, а откат сразу возвращает
 * старую версию без переключения тегов.
 */
export async function addSiteFunctionsFaas(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("site_functions")} (
    site_id TEXT NOT NULL PRIMARY KEY,
    function_id TEXT NOT NULL DEFAULT '',
    function_name TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("site_release_deployments")} (
    release_id TEXT NOT NULL PRIMARY KEY,
    site_id TEXT NOT NULL,
    function_id TEXT NOT NULL DEFAULT '',
    version_id TEXT NOT NULL DEFAULT '',
    version_tag TEXT NOT NULL DEFAULT '',
    runtime TEXT NOT NULL DEFAULT '',
    memory_mb INTEGER NOT NULL DEFAULT 0,
    timeout_ms INTEGER NOT NULL DEFAULT 0,
    package_bucket TEXT NOT NULL DEFAULT '',
    package_object TEXT NOT NULL DEFAULT '',
    package_sha256 TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("site_release_deployments")}_site ON ${ctx.table("site_release_deployments")} (site_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("site_release_deployments")}_status ON ${ctx.table("site_release_deployments")} (status)`);
}

export async function dropSiteFunctionsFaas(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("site_release_deployments")}`);
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("site_functions")}`);
}
