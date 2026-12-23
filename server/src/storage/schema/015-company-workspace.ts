import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Рабочее пространство компании (этап 2): расход кредитов компании по сотрудникам
 * и проектам. Общий расход лежит в `model_usage` под subject `org:<id>`, а эта
 * таблица разбивает его по автору и проекту для отчёта в «Оплате и тарифе».
 *
 * Первичный ключ включает `run_id`: повторная запись того же запуска не удваивает
 * расход компании.
 */
export async function addCompanyWorkspace(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("organization_credit_usage")} (
    org_id TEXT NOT NULL REFERENCES ${ctx.table("organizations")}(id) ON DELETE CASCADE,
    usage_date TEXT NOT NULL,
    run_id TEXT NOT NULL,
    project_id TEXT NOT NULL DEFAULT '',
    actor_id TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'agent',
    credits INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (org_id, usage_date, run_id)
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_${ctx.raw("organization_credit_usage")}_org_date ON ${ctx.table("organization_credit_usage")} (org_id, usage_date)`);
}

export async function dropCompanyWorkspace(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("organization_credit_usage")}`);
}
