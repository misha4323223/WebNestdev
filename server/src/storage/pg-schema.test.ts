import test from "node:test";
import assert from "node:assert/strict";

// Режим и строка соединения читаются при импорте pg.ts: тесту нужен именно путь PostgreSQL.
process.env.WEBNESTDEV_STORAGE = "postgres";
process.env.DATABASE_URL = "postgres://localhost/unused";
process.env.NODE_ENV = "test";

const { verifyStorageSchema } = await import("./pg.js");
const { SCHEMA_VERSION } = await import("./schema/migrations.js");

const PREFIX = "webnestdev";
type Row = Record<string, unknown>;

function fakeDb(options: {
  versions?: number[];
  tables?: string[];
  columns?: Record<string, string[]>;
}) {
  return {
    async query(
      sql: string,
      values?: unknown[],
    ): Promise<{ rows: Row[]; fields?: Array<{ name: string }> }> {
      if (sql.includes("CREATE TABLE IF NOT EXISTS")) return { rows: [] };
      if (sql.includes("SELECT version FROM")) {
        return { rows: (options.versions ?? []).map(version => ({ version })) };
      }
      if (sql.startsWith("SELECT * FROM")) {
        const table = sql.match(/"([^"]+)"/)?.[1] ?? "";
        if (!(options.tables ?? []).includes(table)) {
          throw new Error("relation \"" + table + "\" does not exist");
        }
        return {
          rows: [],
          fields: (options.columns?.[table] ?? []).map(name => ({ name })),
        };
      }
      return { rows: [] };
    },
  };
}

test("неприменённая миграция и пропавшая таблица видны на старте", async () => {
  const db = fakeDb({ versions: [], tables: [] });

  await assert.rejects(
    () => verifyStorageSchema(db),
    (error: Error) =>
      /не применены миграции: 1/.test(error.message) &&
      /нет таблицы webnestdev_users/.test(error.message),
  );
});

test("колонка без миграции называется по имени, а не тонет в 500", async () => {
  const db = fakeDb({
    versions: [SCHEMA_VERSION],
    tables: [`${PREFIX}_users`],
    columns: { [`${PREFIX}_users`]: ["id", "email"] },
  });

  await assert.rejects(
    () => verifyStorageSchema(db),
    (error: Error) =>
      /в таблице webnestdev_users нет колонок: password_hash, created_at, email_verified/.test(
        error.message,
      ),
  );
});
