import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Оплата компаний (этап 2): срок доступа, тариф и места у организации,
 * реквизиты сторон и отметки об оплате/чеке НПД в счетах, настройки продавца
 * и тарифов для платформы.
 *
 * Старые счета и организации не удаляются: недостающие поля получают значения
 * по умолчанию, а организации без тарифа получают 14-дневный пробный срок от
 * даты создания.
 */
export async function addCompanyBilling(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`ALTER TABLE ${ctx.table("organizations")} ADD COLUMN IF NOT EXISTS billing_plan_id TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ${ctx.table("organizations")} ADD COLUMN IF NOT EXISTS billing_period TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ${ctx.table("organizations")} ADD COLUMN IF NOT EXISTS billing_seats INTEGER NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE ${ctx.table("organizations")} ADD COLUMN IF NOT EXISTS paid_until TIMESTAMPTZ`);
  await pool.query(
    `UPDATE ${ctx.table("organizations")}
     SET billing_plan_id = 'pilot', billing_period = 'pilot', billing_seats = 5,
         paid_until = created_at + INTERVAL '14 days'
     WHERE billing_plan_id = ''`,
  );

  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS plan_id TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS plan_name TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS period TEXT NOT NULL DEFAULT 'month'`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS period_months INTEGER NOT NULL DEFAULT 1`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS seats INTEGER NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS buyer_address TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS buyer_signatory TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS seller_json TEXT NOT NULL DEFAULT '{}'`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS payment_claimed_at TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS payment_claimed_by TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS paid_confirmed_by TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS payment_reference TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS receipt_number TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} ADD COLUMN IF NOT EXISTS receipt_issued_at TIMESTAMPTZ`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("organization_invoices")}_org_status ON ${ctx.table("organization_invoices")} (org_id, status, created_at DESC)`);

  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("platform_company_billing")} (
    id TEXT NOT NULL PRIMARY KEY,
    seller_json TEXT NOT NULL DEFAULT '{}',
    plans_json TEXT NOT NULL DEFAULT '[]',
    grace_days INTEGER NOT NULL DEFAULT 3,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}

export async function dropCompanyBilling(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("platform_company_billing")}`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS receipt_issued_at`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS receipt_number`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS payment_reference`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS paid_confirmed_by`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS payment_claimed_by`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS payment_claimed_at`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS seller_json`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS buyer_signatory`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS buyer_address`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS seats`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS period_months`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS period`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS plan_name`);
  await pool.query(`ALTER TABLE ${ctx.table("organization_invoices")} DROP COLUMN IF EXISTS plan_id`);
  await pool.query(`ALTER TABLE ${ctx.table("organizations")} DROP COLUMN IF EXISTS paid_until`);
  await pool.query(`ALTER TABLE ${ctx.table("organizations")} DROP COLUMN IF EXISTS billing_seats`);
  await pool.query(`ALTER TABLE ${ctx.table("organizations")} DROP COLUMN IF EXISTS billing_period`);
  await pool.query(`ALTER TABLE ${ctx.table("organizations")} DROP COLUMN IF EXISTS billing_plan_id`);
}
