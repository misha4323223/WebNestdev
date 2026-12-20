import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Карточки сайтов на публичной витрине. Запись одна на сайт: включение показа создаёт её,
 * выключение удаляет. Ссылка на `sites` с каскадом убирает карточку вместе с сайтом.
 *
 * `status`: `approved` — видна на витрине, `pending` — ждёт проверки модератором (режим
 * премодерации), `hidden` — скрыта модератором; причина скрытия лежит в `moderation_note`.
 */
export async function addShowcaseEntries(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("showcase_entries")} (
    site_id TEXT NOT NULL PRIMARY KEY REFERENCES ${ctx.table("sites")}(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL,
    author_name TEXT NOT NULL DEFAULT '',
    cover_url TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'approved',
    moderation_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CONSTRAINT showcase_entries_status_check CHECK (status IN ('pending', 'approved', 'hidden')),
    CONSTRAINT showcase_entries_category_check CHECK (category IN ('site', 'shop', 'app', 'game'))
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("showcase_entries")}_status ON ${ctx.table("showcase_entries")} (status, updated_at DESC)`);
}

export async function dropShowcaseEntries(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("showcase_entries")}`);
}
