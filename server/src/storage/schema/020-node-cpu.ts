import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Метрики процессора в реестре узлов: занятость CPU, load average и число ядер.
 *
 * Значения необязательные: у старых строк и у узлов без heartbeat они NULL, и API отдаёт
 * `cpuPercent: null`, а не ноль. `cpu_cores = 0` означает «неизвестно».
 */
export async function addNodeCpu(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`ALTER TABLE ${ctx.table("nodes")} ADD COLUMN IF NOT EXISTS cpu_percent DOUBLE PRECISION`);
  await pool.query(`ALTER TABLE ${ctx.table("nodes")} ADD COLUMN IF NOT EXISTS load_avg_1m DOUBLE PRECISION`);
  await pool.query(`ALTER TABLE ${ctx.table("nodes")} ADD COLUMN IF NOT EXISTS cpu_cores INTEGER NOT NULL DEFAULT 0`);
}

export async function dropNodeCpu(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`ALTER TABLE ${ctx.table("nodes")} DROP COLUMN IF EXISTS cpu_percent`);
  await pool.query(`ALTER TABLE ${ctx.table("nodes")} DROP COLUMN IF EXISTS load_avg_1m`);
  await pool.query(`ALTER TABLE ${ctx.table("nodes")} DROP COLUMN IF EXISTS cpu_cores`);
}
