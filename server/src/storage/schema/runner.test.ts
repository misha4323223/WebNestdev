import assert from "node:assert/strict";
import test from "node:test";
import type { SchemaContext, SqlQueryable } from "../queryable.js";
import {
  appliedVersions,
  applyPendingMigrations,
  poolMigrationTarget,
  rollbackMigration,
  validateMigrations,
  type SchemaMigration,
} from "./runner.js";

const TABLE = '"t_schema_migrations"';
const CTX: SchemaContext = { table: name => `"t_${name}"`, raw: name => `t_${name}` };

function migration(version: number, extra: Partial<SchemaMigration> = {}): SchemaMigration {
  return {
    version,
    name: "m" + version,
    up: async db => {
      await db.query("SELECT up_" + version);
    },
    ...extra,
  };
}

/** Цель без PostgreSQL: отвечает списком уже применённых версий и помнит вызовы. */
function fakeTarget(applied: number[] = []) {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  const events: string[] = [];
  const db: SqlQueryable = {
    query: async (sql, values) => {
      calls.push({ sql, values });
      if (/SELECT version FROM/.test(sql)) return { rows: applied.map(version => ({ version })) };
      return { rows: [] };
    },
  };
  return {
    calls,
    events,
    query: db.query,
    transaction: async <T>(action: (tx: SqlQueryable) => Promise<T>): Promise<T> => {
      events.push("BEGIN");
      try {
        const result = await action(db);
        events.push("COMMIT");
        return result;
      } catch (error) {
        events.push("ROLLBACK");
        throw error;
      }
    },
  };
}

test("на чистой базе применяет все версии по порядку и записывает каждую", async () => {
  const target = fakeTarget();
  const applied = await applyPendingMigrations(target, TABLE, [migration(2), migration(1)], CTX);

  assert.deepEqual(applied, [1, 2]);
  const ups = target.calls.filter(call => call.sql.startsWith("SELECT up_")).map(call => call.sql);
  assert.deepEqual(ups, ["SELECT up_1", "SELECT up_2"]);
  const inserts = target.calls.filter(call => call.sql.includes("INSERT INTO"));
  assert.deepEqual(inserts.map(call => call.values), [
    [1, "m1"],
    [2, "m2"],
  ]);
  assert.deepEqual(target.events, ["BEGIN", "COMMIT", "BEGIN", "COMMIT"]);
});

test("применённые версии пропускаются", async () => {
  const target = fakeTarget([1]);
  const applied = await applyPendingMigrations(target, TABLE, [migration(1), migration(2)], CTX);

  assert.deepEqual(applied, [2]);
  assert.ok(!target.calls.some(call => call.sql === "SELECT up_1"));
  assert.ok(target.calls.some(call => call.sql === "SELECT up_2"));
});

test("когда всё применено, DDL миграций не выполняется", async () => {
  const target = fakeTarget([1, 2]);
  assert.deepEqual(await applyPendingMigrations(target, TABLE, [migration(1), migration(2)], CTX), []);

  // Остаются только учётная таблица и чтение версий: ни одного `up`.
  assert.equal(target.calls.length, 2);
  assert.match(target.calls[0]?.sql ?? "", /^CREATE TABLE IF NOT EXISTS/);
  assert.match(target.calls[1]?.sql ?? "", /^SELECT version FROM/);
});

test("ошибка up откатывает транзакцию и не записывает версию", async () => {
  const target = fakeTarget();
  const broken = migration(1, {
    up: async () => {
      throw new Error("схема не готова");
    },
  });

  await assert.rejects(
    applyPendingMigrations(target, TABLE, [broken, migration(2)], CTX),
    /схема не готова/,
  );
  assert.ok(target.events.includes("ROLLBACK"));
  assert.ok(!target.calls.some(call => call.sql.includes("INSERT INTO")));
  assert.ok(!target.calls.some(call => call.sql === "SELECT up_2"));
});

test("миграция снимает statement_timeout только в своей транзакции", async () => {
  const queries: string[] = [];
  let released = 0;
  const client = {
    query: async (sql: string) => {
      queries.push(sql);
      return { rows: [] };
    },
    release: () => {
      released += 1;
    },
  };
  const pool = { connect: async () => client } as unknown as Parameters<typeof poolMigrationTarget>[0];
  const target = poolMigrationTarget(pool);

  await target.transaction(async tx => {
    await tx.query("SELECT long_ddl");
  });

  // SET LOCAL действует до COMMIT и возвращает пул в прежний режим, а соединение освобождается.
  assert.deepEqual(queries, ["BEGIN", "SET LOCAL statement_timeout = 0", "SELECT long_ddl", "COMMIT"]);
  assert.equal(released, 1);
});

test("реестр с дублем или нулевой версией — ошибка до обращения к базе", () => {
  assert.throws(() => validateMigrations([migration(1), migration(1)]), /повторяется/);
  assert.throws(() => validateMigrations([migration(0)]), /положительным целым/);
});

test("appliedVersions возвращает отсортированные числа", async () => {
  const target = fakeTarget([2, 1]);
  assert.deepEqual(await appliedVersions(target, TABLE), [1, 2]);
});

test("откат последней версии выполняет down и удаляет запись", async () => {
  const target = fakeTarget([1, 2]);
  const second = migration(2, {
    down: async db => {
      await db.query("SELECT down_2");
    },
  });

  await rollbackMigration(target, TABLE, [migration(1), second], CTX, 2);

  assert.ok(target.calls.some(call => call.sql === "SELECT down_2"));
  const deletion = target.calls.find(call => call.sql.includes("DELETE FROM"));
  assert.deepEqual(deletion?.values, [2]);
});

test("базовую версию без down откатить нельзя — только из дампа или PITR", async () => {
  const target = fakeTarget([1]);
  await assert.rejects(rollbackMigration(target, TABLE, [migration(1)], CTX, 1), /PITR/);
});

test("откат не последней версии запрещён", async () => {
  const target = fakeTarget([1, 2]);
  const first = migration(1, { down: async () => undefined });
  await assert.rejects(rollbackMigration(target, TABLE, [first, migration(2)], CTX, 1), /последнюю применённую/);
});

test("откат версии, которой нет в базе или в коде, отклоняется", async () => {
  await assert.rejects(rollbackMigration(fakeTarget([]), TABLE, [migration(1)], CTX, 1), /не применена/);
  await assert.rejects(rollbackMigration(fakeTarget([3]), TABLE, [migration(1)], CTX, 3), /отсутствует в коде/);
});
