import assert from "node:assert/strict";
import test from "node:test";
import { setTenantAccess } from "./access.js";
import { tenantNames } from "./sql.js";

function fakeDb(relations: Array<{ relname: string; relkind: string }> = [{ relname: "\"tenant_x\".\"orders\"", relkind: "r" }]) {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  return {
    calls,
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes("current_database()")) return { rows: [{ name: "webnestdev" }] };
      if (sql.includes("FROM pg_class")) {
        return { rows: relations };
      }
      return { rows: [] };
    },
  };
}

test("read-only отбирает владение схемой и объектами, отзывает права и закрывает сессии", async () => {
  const db = fakeDb();
  const names = tenantNames("user-1");
  await setTenantAccess(db, names, true);
  const sql = db.calls.map(call => call.sql).join("\n");
  assert.match(sql, /ALTER SCHEMA \"[^\"]+\" OWNER TO CURRENT_USER/);
  assert.match(sql, /REVOKE CREATE ON SCHEMA/);
  assert.match(sql, /REVOKE CREATE ON DATABASE \"webnestdev\" FROM \"tenant_[0-9a-f]{16}\"/);
  assert.match(sql, /ALTER TABLE \"[^\"]+\"\.\"orders\" OWNER TO CURRENT_USER/);
  assert.match(sql, /REVOKE ALL PRIVILEGES ON ALL TABLES/);
  assert.match(sql, /REVOKE USAGE ON SCHEMA/);
  assert.match(sql, /CONNECTION LIMIT 0/);
  assert.match(sql, /default_transaction_read_only = on/);
  assert.ok(
    sql.indexOf("CONNECTION LIMIT 0") < sql.indexOf("ALTER SCHEMA"),
    "вход закрывается до смены владельца: ошибка в середине не оставляет доступ",
  );
  assert.match(sql, /pg_terminate_backend/);
  assert.match(sql, /REVOKE \"[^\"]+\" FROM CURRENT_USER/, "временное членство снимается");
});

test("привязанная к таблице sequence не переносится отдельно: её переносит ALTER TABLE", async () => {
  for (const readOnly of [true, false]) {
    const db = fakeDb();
    await setTenantAccess(db, tenantNames("user-1"), readOnly);
    const relations = db.calls.find(call => call.sql.includes("FROM pg_class"));
    assert.ok(relations, "список отношений запрашивается");
    // PostgreSQL отвечает «cannot change owner of sequence … linked to table» на прямой перенос,
    // поэтому такие sequence исключены в самом запросе, а не после ошибки.
    assert.match(relations.sql, /FROM pg_depend/);
    assert.match(relations.sql, /deptype = 'a'/);
  }
});

test("самостоятельная sequence по-прежнему переносится отдельным оператором", async () => {
  const db = fakeDb([{ relname: "\"tenant_x\".\"ticket_no\"", relkind: "S" }]);
  await setTenantAccess(db, tenantNames("user-1"), false);
  assert.ok(db.calls.some(call => /ALTER SEQUENCE \"tenant_x\"\.\"ticket_no\" OWNER TO/.test(call.sql)));
});

test("возврат квоты возвращает владение и права, не трогая владельца схемы", async () => {
  const db = fakeDb();
  const names = tenantNames("user-1");
  await setTenantAccess(db, names, false);
  const sql = db.calls.map(call => call.sql).join("\n");
  assert.match(sql, /GRANT USAGE, CREATE ON SCHEMA/);
  assert.match(sql, /GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE/);
  assert.match(sql, /ALTER TABLE \"[^\"]+\"\.\"orders\" OWNER TO \"[^\"]+\"/);
  assert.match(sql, /CONNECTION LIMIT 5/);
  assert.match(sql, /default_transaction_read_only = off/);
  assert.doesNotMatch(sql, /REVOKE ALL PRIVILEGES ON ALL TABLES/);
});
