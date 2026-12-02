/**
 * Миграции схемы вручную: статус, применение, откат.
 *
 * Сервер применяет миграции сам при старте (под advisory-локом). Скрипт нужен, когда их
 * надо увидеть или откатить без перезапуска API:
 *
 *   node server/dist/scripts/schema-migrate.js status
 *   node server/dist/scripts/schema-migrate.js up
 *   node server/dist/scripts/schema-migrate.js down 2
 *
 * `down` принимает точную версию и только последнюю применённую. У базовой схемы отката нет:
 * её восстановление — дамп или PITR, а не серия `DROP`.
 */
import { Pool } from "pg";
import { getTable } from "../storage/pg.js";
import type { SchemaContext } from "../storage/queryable.js";
import { MIGRATIONS, SCHEMA_VERSION } from "../storage/schema/migrations.js";
import {
  appliedVersions,
  applyPendingMigrations,
  poolMigrationTarget,
  rollbackMigration,
} from "../storage/schema/runner.js";

const command = process.argv[2] ?? "status";
const versionArg = process.argv[3];
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  console.error("[schema] DATABASE_URL не задан");
  process.exit(2);
}

const ctx: SchemaContext = {
  table: name => `"${getTable(name)}"`,
  raw: name => getTable(name),
};
const table = ctx.table("schema_migrations");
const pool = new Pool({ connectionString, max: 1 });
const target = poolMigrationTarget(pool);

try {
  if (command === "status") {
    const applied = await appliedVersions(pool, table);
    const pending = MIGRATIONS.filter(migration => !applied.includes(migration.version)).map(
      migration => "v" + migration.version + " (" + migration.name + ")",
    );
    console.log("[schema] текущая версия кода: v" + SCHEMA_VERSION);
    console.log("[schema] применено: " + (applied.length ? applied.map(v => "v" + v).join(", ") : "ничего"));
    console.log("[schema] ожидает: " + (pending.length ? pending.join(", ") : "нет"));
  } else if (command === "up") {
    const applied = await applyPendingMigrations(target, table, [...MIGRATIONS], ctx, line =>
      console.log("[schema] " + line),
    );
    console.log("[schema] применено версий: " + applied.length);
  } else if (command === "down") {
    const version = Number(versionArg);
    if (!Number.isInteger(version) || version <= 0) {
      console.error("[schema] для down нужна версия: down <version>");
      process.exit(2);
    }
    await rollbackMigration(target, table, [...MIGRATIONS], ctx, version, line =>
      console.log("[schema] " + line),
    );
  } else {
    console.error("[schema] неизвестная команда " + command + " (status, up, down <version>)");
    process.exit(2);
  }
} catch (error) {
  console.error("[schema] ошибка: " + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
} finally {
  await pool.end();
}
