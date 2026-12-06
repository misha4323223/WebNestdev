import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Иконка проекта — тип продукта (сайт, магазин, B2B, SaaS, приложение, игра, AI), а не
 * картинка: в базе лежит идентификатор из общего списка, панель рисует его сама. Пустое
 * значение означает «не выбрана»: список и рабочая область показывают нейтральную иконку.
 */
export async function addProjectIcon(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(
    `ALTER TABLE ${ctx.table("projects")} ADD COLUMN IF NOT EXISTS icon TEXT NOT NULL DEFAULT ''`,
  );
}

export async function dropProjectIcon(pool: SqlQueryable, ctx: SchemaContext) {
  await pool.query(`ALTER TABLE ${ctx.table("projects")} DROP COLUMN IF EXISTS icon`);
}
