import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Срок оплаченного периода у платежа и подписки.
 *
 * Раньше подписка всегда была месячной, поэтому срок не хранился. Годовая оплата продаёт
 * сразу 12 месяцев, и по одной только сумме нельзя отличить «дорогой месяц» от «дешёвый год».
 * `months` = 1 у всех старых записей — поведение прежнее, а продление и срок читают это поле.
 */
export async function addBillingPeriod(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(
    `ALTER TABLE ${ctx.table("billing_payments")} ADD COLUMN IF NOT EXISTS months INTEGER NOT NULL DEFAULT 1`,
  );
  await pool.query(
    `ALTER TABLE ${ctx.table("billing_subscriptions")} ADD COLUMN IF NOT EXISTS months INTEGER NOT NULL DEFAULT 1`,
  );
}

export async function dropBillingPeriod(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`ALTER TABLE ${ctx.table("billing_payments")} DROP COLUMN IF EXISTS months`);
  await pool.query(`ALTER TABLE ${ctx.table("billing_subscriptions")} DROP COLUMN IF EXISTS months`);
}
