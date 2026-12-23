import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Докупка кредитов компании: счёт на кредиты хранит их количество в `credits`,
 * чтобы подтверждение оплаты начислило кредиты и не меняло тариф и срок доступа.
 */
export async function addOrganizationCreditInvoices(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS credits INTEGER NOT NULL DEFAULT 0`);
}

export async function dropOrganizationCreditInvoices(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS credits`);
}
