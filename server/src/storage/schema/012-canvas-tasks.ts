import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Задачи живого канваса: выделение в предпросмотре, комментарий и готовый текст для агента.
 *
 * Задачу создаёт вкладка канваса, а забирает рабочая область, поэтому она переживает
 * перезагрузку и ждёт открытия чата (`status = 'pending'`). Внешнего ключа на `projects`
 * нет намеренно: запись не должна мешать порядку удаления проекта, а очищает её
 * `removeProjectCanvasTasks` при удалении.
 */
export async function addCanvasTasks(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ${ctx.table("project_canvas_tasks")} (
    id TEXT NOT NULL PRIMARY KEY,
    project_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_by_email TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    claimed_by TEXT NOT NULL DEFAULT '',
    claimed_at TEXT NOT NULL DEFAULT '',
    comment TEXT NOT NULL DEFAULT '',
    selection_json TEXT NOT NULL DEFAULT '{}',
    screenshot_json TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL DEFAULT ''
  )`);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_${ctx.raw("project_canvas_tasks")}_queue ON ${ctx.table("project_canvas_tasks")} (project_id, status, created_at)`,
  );
}

export async function dropCanvasTasks(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`DROP TABLE IF EXISTS ${ctx.table("project_canvas_tasks")}`);
}
