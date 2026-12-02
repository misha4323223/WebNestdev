import { applyBaselineSchema } from "./001-baseline.js";
import type { SchemaMigration } from "./runner.js";

/**
 * Реестр миграций: единственное место, где видно, из каких версий состоит схема.
 *
 * Новая правка схемы — новый файл `00N-<что-меняется>.ts` и строка в конце списка. Уже
 * применённые файлы не редактируются: их содержимое не попадёт в базу, где версия записана.
 */
export const MIGRATIONS: readonly SchemaMigration[] = [
  { version: 1, name: "baseline", up: applyBaselineSchema },
];

/** Текущая версия схемы — последняя в реестре. */
export const SCHEMA_VERSION = MIGRATIONS.reduce((max, migration) => Math.max(max, migration.version), 0);
