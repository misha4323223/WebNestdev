import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Совместный доступ к проекту: участники с ролями и одноразовые приглашения.
 * Владелец в project_members не хранится — им остаётся projects.user_id.
 */
export async function addProjectCollaboration(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("project_members")} (
    project_id TEXT NOT NULL REFERENCES ${ctx.table("projects")}(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES ${ctx.table("users")}(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    added_by TEXT NOT NULL,
    PRIMARY KEY (project_id, user_id)
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("project_members")}_user ON ${ctx.table("project_members")} (user_id, added_at DESC)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("project_invites")} (
    id TEXT NOT NULL PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES ${ctx.table("projects")}(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
    email TEXT,
    token_hash TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    accepted_at TIMESTAMPTZ,
    accepted_by TEXT
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("project_invites")}_project ON ${ctx.table("project_invites")} (project_id, created_at DESC)`);
  // Автор сообщения пользователя в общем чате: { id, email } в JSON. Пусто — старые сообщения.
  await pool.query(
    `ALTER TABLE ${ctx.table("conversation_messages")} ADD COLUMN IF NOT EXISTS author_json TEXT NOT NULL DEFAULT ''`,
  );
}

export async function dropProjectCollaboration(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`ALTER TABLE ${ctx.table("conversation_messages")} DROP COLUMN IF EXISTS author_json`);
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("project_invites")}`);
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("project_members")}`);
}
