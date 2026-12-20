import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Защита домена публикации: журнал новых адресов и жалобы на нарушения.
 *
 * `hosting_address_events` хранит только факты появления новых публичных адресов
 * (`first-publish` — первая успешная публикация сайта, `slug-change` — смена адреса уже
 * публиковавшегося сайта). По ним считается лимит «1 новый адрес в 30 минут и не больше 3
 * за сутки». Внешнего ключа на `sites` намеренно нет: история должна переживать удаление
 * сайта, иначе удалением можно было бы обнулить лимит.
 *
 * `abuse_complaints` — жалобы с публичной формы `/legal/abuse`. Цель жалобы сохраняется
 * снимком (`target_url`, `target_kind`, `site_id`, `site_slug`, `site_owner_id`), потому что
 * сайт или домен могут измениться или исчезнуть до разбора. Статус меняет администратор.
 */
export async function addAbuseProtection(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("hosting_address_events")} (
    id TEXT NOT NULL PRIMARY KEY,
    user_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    kind TEXT NOT NULL,
    release_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    CONSTRAINT hosting_address_events_kind_check CHECK (kind IN ('first-publish', 'slug-change'))
  )`);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_${ctx.raw("hosting_address_events")}_user ON ${ctx.table("hosting_address_events")} (user_id, created_at DESC)`,
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_${ctx.raw("hosting_address_events")}_release ON ${ctx.table("hosting_address_events")} (release_id)`,
  );

  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("abuse_complaints")} (
    id TEXT NOT NULL PRIMARY KEY,
    target_url TEXT NOT NULL,
    target_host TEXT NOT NULL,
    target_kind TEXT NOT NULL DEFAULT 'unknown',
    site_id TEXT NOT NULL DEFAULT '',
    site_slug TEXT NOT NULL DEFAULT '',
    site_owner_id TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL,
    description TEXT NOT NULL,
    evidence TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    contact_email TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new',
    admin_note TEXT NOT NULL DEFAULT '',
    handled_by TEXT NOT NULL DEFAULT '',
    handled_by_label TEXT NOT NULL DEFAULT '',
    handled_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CONSTRAINT abuse_complaints_kind_check CHECK (target_kind IN ('platform', 'custom', 'unknown')),
    CONSTRAINT abuse_complaints_status_check CHECK (status IN ('new', 'reviewing', 'resolved', 'rejected')),
    CONSTRAINT abuse_complaints_category_check CHECK (category IN (
      'illegal-content', 'fraud-phishing', 'copyright', 'trademark', 'privacy', 'malware', 'spam', 'other'
    ))
  )`);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_${ctx.raw("abuse_complaints")}_status ON ${ctx.table("abuse_complaints")} (status, created_at DESC)`,
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_${ctx.raw("abuse_complaints")}_site ON ${ctx.table("abuse_complaints")} (site_id, created_at DESC)`,
  );
}

export async function dropAbuseProtection(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("abuse_complaints")}`);
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("hosting_address_events")}`);
}
