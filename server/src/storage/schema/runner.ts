import type { Pool } from "pg";
import type { SchemaContext, SqlQueryable } from "../queryable.js";

/**
 * Нумерованные миграции схемы.
 *
 * Каждая версия применяется один раз: запись о ней лежит в `<prefix>_schema_migrations`,
 * а операторы версии выполняются в одной транзакции — при ошибке не остаётся половины
 * изменений (DDL в PostgreSQL транзакционный).
 *
 * `down` необязателен. Он есть у миграций, где откат имеет однозначный смысл (например,
 * «убрать добавленную колонку»); у базовой схемы его нет — её откат означает восстановление
 * из дампа или PITR, а не серию `DROP`.
 */

export type SchemaMigration = {
  version: number;
  name: string;
  up: (db: SqlQueryable, ctx: SchemaContext) => Promise<void>;
  down?: (db: SqlQueryable, ctx: SchemaContext) => Promise<void>;
};

/** Исполнитель, умеющий транзакцию на отдельном соединении. */
export type MigrationTarget = SqlQueryable & {
  transaction<T>(action: (tx: SqlQueryable) => Promise<T>): Promise<T>;
};

/** Пул как цель миграций: транзакция берёт своё соединение и возвращает его обратно. */
export function poolMigrationTarget(pool: Pool): MigrationTarget {
  return {
    query: (sql, values) => pool.query(sql, values),
    transaction: async action => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // У пула есть statement_timeout для запросов API, но DDL легитимно бывает долгим
        // (CREATE INDEX, ALTER TABLE на большой таблице). SET LOCAL действует до конца
        // транзакции и не задевает другие запросы, которые берут соединения из того же пула.
        await client.query("SET LOCAL statement_timeout = 0");
        const result = await action(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

const MIGRATIONS_DDL = (table: string) =>
  `CREATE TABLE IF NOT EXISTS ${table} (
    version INTEGER NOT NULL PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;

export async function ensureMigrationsTable(db: SqlQueryable, table: string): Promise<void> {
  await db.query(MIGRATIONS_DDL(table));
}

export async function appliedVersions(db: SqlQueryable, table: string): Promise<number[]> {
  await ensureMigrationsTable(db, table);
  const result = await db.query(`SELECT version FROM ${table} ORDER BY version`);
  return result.rows
    .map(row => Number(row.version))
    .filter(version => Number.isFinite(version))
    .sort((left, right) => left - right);
}

/** Проверка реестра до обращения к базе: дубли и «дыры» — ошибка кода, а не данных. */
export function validateMigrations(migrations: SchemaMigration[]): void {
  const seen = new Set<number>();
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version <= 0) {
      throw new Error("версия миграции должна быть положительным целым: " + migration.version);
    }
    if (seen.has(migration.version)) {
      throw new Error("версия миграции повторяется: " + migration.version);
    }
    seen.add(migration.version);
  }
}

export type MigrationLog = (line: string) => void;

/**
 * Применяет все версии выше последней записанной. Возвращает список применённых версий;
 * пустой список означает, что схема уже актуальна и DDL не выполнялся.
 */
export async function applyPendingMigrations(
  target: MigrationTarget,
  table: string,
  migrations: SchemaMigration[],
  ctx: SchemaContext,
  log: MigrationLog = () => undefined,
): Promise<number[]> {
  validateMigrations(migrations);
  const applied = new Set(await appliedVersions(target, table));
  const pending = migrations
    .filter(migration => !applied.has(migration.version))
    .sort((left, right) => left.version - right.version);
  const done: number[] = [];
  for (const migration of pending) {
    log("миграция v" + migration.version + " (" + migration.name + "): применяю");
    await target.transaction(async tx => {
      await migration.up(tx, ctx);
      await tx.query(`INSERT INTO ${table} (version, name) VALUES ($1, $2)`, [
        migration.version,
        migration.name,
      ]);
    });
    done.push(migration.version);
    log("миграция v" + migration.version + " (" + migration.name + "): применена");
  }
  return done;
}

/**
 * Откат одной версии. Только последняя применённая и только если у неё есть `down`:
 * иначе легко оставить базу в состоянии, которого не ждёт ни один код.
 */
export async function rollbackMigration(
  target: MigrationTarget,
  table: string,
  migrations: SchemaMigration[],
  ctx: SchemaContext,
  version: number,
  log: MigrationLog = () => undefined,
): Promise<void> {
  validateMigrations(migrations);
  const applied = await appliedVersions(target, table);
  if (!applied.includes(version)) {
    throw new Error("версия " + version + " не применена");
  }
  const latest = Math.max(...applied);
  if (version !== latest) {
    throw new Error("откатывать можно только последнюю применённую версию (" + latest + ")");
  }
  const migration = migrations.find(candidate => candidate.version === version);
  if (!migration) {
    throw new Error("версия " + version + " есть в базе, но отсутствует в коде");
  }
  if (!migration.down) {
    throw new Error(
      "у миграции v" + version + " (" + migration.name + ") нет down: откат — восстановление из дампа или PITR",
    );
  }
  log("миграция v" + version + " (" + migration.name + "): откатываю");
  await target.transaction(async tx => {
    await migration.down!(tx, ctx);
    await tx.query(`DELETE FROM ${table} WHERE version = $1`, [version]);
  });
  log("миграция v" + version + " (" + migration.name + "): откачена");
}
