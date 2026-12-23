import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Доступ к «Интерпрайзу» по почте: запись хранит почту клиента, одноразовый токен
 * (только хеш), срок ссылки и статус. Доступ не меняет личный тариф и не привязывает
 * компанию: после входа клиент сам выбирает тариф компании и выставляет счёт.
 */
export async function addEnterpriseAccess(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("enterprise_access")} (
    id TEXT NOT NULL PRIMARY KEY,
    email TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked')),
    note TEXT NOT NULL DEFAULT '',
    token_hash TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by TEXT NOT NULL DEFAULT '',
    created_by_email TEXT NOT NULL DEFAULT '',
    sent_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL,
    accepted_at TIMESTAMPTZ,
    accepted_by TEXT NOT NULL DEFAULT '',
    access_until TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    revoked_by TEXT NOT NULL DEFAULT ''
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("enterprise_access")}_email ON ${ctx.table("enterprise_access")} (email, created_at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("enterprise_access")}_accepted_by ON ${ctx.table("enterprise_access")} (accepted_by)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("enterprise_access")}_token ON ${ctx.table("enterprise_access")} (token_hash)`);
}

export async function dropEnterpriseAccess(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("enterprise_access")}`);
}
