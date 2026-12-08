import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Промокоды и их погашения.
 *
 * `promo_codes` хранит только HMAC-хеш кода: по дампу базы нельзя прочитать сами коды и
 * подставить их вручную. Подсказка (`code_hint`) нужна админке, чтобы отличать строки.
 *
 * `promo_redemptions` — журнал применений. Запись создаётся при выставлении счёта (`reserved`)
 * и подтверждается только по ResultURL (`applied`). Именно резерв, а не один факт оплаты,
 * закрывает лимиты: иначе десять одновременных счетов по коду «на один раз» все получили бы
 * скидку и оплатились. Частичный уникальный индекс не даёт одному аккаунту держать два
 * активных применения одного кода.
 *
 * В платеже сохраняются базовая цена, промокод и процент: без этого нельзя ни разобрать
 * скидку в отчёте, ни понять, почему сумма отличается от витрины.
 */
export async function addPromoCodes(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("promo_codes")} (
    id TEXT NOT NULL PRIMARY KEY,
    code_hash TEXT NOT NULL,
    code_hint TEXT NOT NULL DEFAULT '',
    label TEXT NOT NULL DEFAULT '',
    discount_percent INTEGER NOT NULL,
    plans TEXT NOT NULL DEFAULT '',
    starts_at TEXT,
    ends_at TEXT,
    max_redemptions INTEGER NOT NULL DEFAULT 0,
    max_per_user INTEGER NOT NULL DEFAULT 1,
    enabled BOOLEAN NOT NULL DEFAULT true,
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  // Уникальность только среди живых кодов: удалённый код можно создать снова, история
  // погашений при этом остаётся привязанной к прежней строке.
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${ctx.raw("promo_codes")}_hash ON ${ctx.table("promo_codes")} (code_hash) WHERE deleted_at IS NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("promo_codes")}_created ON ${ctx.table("promo_codes")} (created_at)`);

  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("promo_redemptions")} (
    id TEXT NOT NULL PRIMARY KEY,
    code_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    inv_id BIGINT NOT NULL,
    status TEXT NOT NULL,
    discount_percent INTEGER NOT NULL,
    base_amount BIGINT NOT NULL,
    amount BIGINT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    applied_at TEXT
  )`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${ctx.raw("promo_redemptions")}_user ON ${ctx.table("promo_redemptions")} (code_id, user_id) WHERE status <> 'released'`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("promo_redemptions")}_code ON ${ctx.table("promo_redemptions")} (code_id, status, expires_at)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("promo_redemptions")}_inv ON ${ctx.table("promo_redemptions")} (inv_id)`);

  await pool.query(`ALTER TABLE ${ctx.table("billing_payments")} ADD COLUMN IF NOT EXISTS base_amount BIGINT`);
  await pool.query(`ALTER TABLE ${ctx.table("billing_payments")} ADD COLUMN IF NOT EXISTS promo_code_id TEXT`);
  await pool.query(`ALTER TABLE ${ctx.table("billing_payments")} ADD COLUMN IF NOT EXISTS promo_discount INTEGER`);
}

export async function dropPromoCodes(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("promo_redemptions")}`);
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("promo_codes")}`);
  await pool.query(`ALTER TABLE ${ctx.table("billing_payments")} DROP COLUMN IF EXISTS promo_discount`);
  await pool.query(`ALTER TABLE ${ctx.table("billing_payments")} DROP COLUMN IF EXISTS promo_code_id`);
  await pool.query(`ALTER TABLE ${ctx.table("billing_payments")} DROP COLUMN IF EXISTS base_amount`);
}
