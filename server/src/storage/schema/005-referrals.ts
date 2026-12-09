import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Реферальные коды и приглашения.
 *
 * `referral_codes` — личный код аккаунта. Код публичный (он стоит в ссылке), поэтому хранится
 * как есть; уникальность обязательна: по коду ищется пригласивший.
 *
 * `referrals` — одна строка на приглашённого. Первичный ключ по `invited_user_id` не даёт
 * привязать аккаунт к двум пригласившим и получить награду дважды. `status` идёт от `pending`
 * (зарегистрировался) к `rewarded` (оплатил, кредиты начислены); `inv_id` хранит счёт, по
 * которому это произошло.
 */
export async function addReferrals(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("referral_codes")} (
    user_id TEXT NOT NULL PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  )`);

  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("referrals")} (
    invited_user_id TEXT NOT NULL PRIMARY KEY,
    inviter_user_id TEXT NOT NULL,
    code TEXT NOT NULL,
    status TEXT NOT NULL,
    inv_id BIGINT,
    credits INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    rewarded_at TEXT
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("referrals")}_inviter ON ${ctx.table("referrals")} (inviter_user_id)`);
}

export async function dropReferrals(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("referrals")}`);
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("referral_codes")}`);
}
