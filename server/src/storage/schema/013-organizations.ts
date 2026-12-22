import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Этап 2 «Компании и отделы»: организации, участники и роли, общие проекты,
 * счета и акты, журнал действий, пилоты и TOTP-секреты пользователей.
 *
 * Все таблицы новые: существующие данные и структура не меняются.
 */
export async function addOrganizations(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("organizations")} (
    id TEXT NOT NULL PRIMARY KEY,
    name TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);

  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("organization_members")} (
    org_id TEXT NOT NULL REFERENCES ${ctx.table("organizations")}(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES ${ctx.table("users")}(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    added_by TEXT NOT NULL,
    PRIMARY KEY (org_id, user_id)
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("organization_members")}_user ON ${ctx.table("organization_members")} (user_id, added_at DESC)`);

  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("organization_projects")} (
    org_id TEXT NOT NULL REFERENCES ${ctx.table("organizations")}(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL UNIQUE,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    added_by TEXT NOT NULL,
    PRIMARY KEY (org_id, project_id)
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("organization_projects")}_org ON ${ctx.table("organization_projects")} (org_id, added_at DESC)`);

  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("organization_invoices")} (
    id TEXT NOT NULL PRIMARY KEY,
    org_id TEXT NOT NULL REFERENCES ${ctx.table("organizations")}(id) ON DELETE CASCADE,
    number TEXT NOT NULL,
    legal_name TEXT NOT NULL,
    inn TEXT NOT NULL,
    kpp TEXT NOT NULL DEFAULT '',
    amount_rub INTEGER NOT NULL CHECK (amount_rub > 0),
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'paid', 'canceled')),
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    paid_at TIMESTAMPTZ,
    act_number TEXT NOT NULL DEFAULT '',
    act_date TIMESTAMPTZ
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("organization_invoices")}_org ON ${ctx.table("organization_invoices")} (org_id, created_at DESC)`);

  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("organization_audit")} (
    id TEXT NOT NULL PRIMARY KEY,
    org_id TEXT NOT NULL REFERENCES ${ctx.table("organizations")}(id) ON DELETE CASCADE,
    at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actor_id TEXT NOT NULL,
    actor_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    details_json TEXT NOT NULL DEFAULT '{}'
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("organization_audit")}_org ON ${ctx.table("organization_audit")} (org_id, at DESC)`);

  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("organization_pilots")} (
    org_id TEXT NOT NULL PRIMARY KEY REFERENCES ${ctx.table("organizations")}(id) ON DELETE CASCADE,
    department TEXT NOT NULL,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    started_by TEXT NOT NULL
  )`);

  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("user_totp")} (
    user_id TEXT NOT NULL PRIMARY KEY REFERENCES ${ctx.table("users")}(id) ON DELETE CASCADE,
    pending_secret TEXT NOT NULL DEFAULT '',
    secret TEXT NOT NULL DEFAULT '',
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    recovery_hashes_json TEXT NOT NULL DEFAULT '[]',
    last_step INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}

export async function dropOrganizations(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("user_totp")}`);
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("organization_pilots")}`);
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("organization_audit")}`);
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("organization_invoices")}`);
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("organization_projects")}`);
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("organization_members")}`);
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("organizations")}`);
}
