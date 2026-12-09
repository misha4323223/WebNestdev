import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Память разговора: главы рабочей памяти, собранные из истории, которая уже вышла из окна.
 *
 * Раньше они жили только внутри запуска (`agent/history-chapters.ts`): каждый новый запуск
 * заново сворачивал всю сохранённую историю в те же несколько килобайт. Колонка пустая по
 * умолчанию — запуск без сохранённой памяти ведёт себя как раньше.
 */
export async function addConversationMemory(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(
    `ALTER TABLE ${ctx.table("conversations")} ADD COLUMN IF NOT EXISTS memory_json TEXT NOT NULL DEFAULT ''`,
  );
}

export async function dropConversationMemory(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`ALTER TABLE ${ctx.table("conversations")} DROP COLUMN IF EXISTS memory_json`);
}
