import assert from "node:assert/strict";
import test from "node:test";
import { applyClientDatabaseQuotas, clientDatabaseUrl, maskClientDatabaseUrl } from "./service.js";
import { LIST_TENANTS_SQL, SCHEMA_SIZE_SQL } from "./sql.js";
import type { SqlExecutor } from "./provision.js";
import type { PlanId } from "../../account/plans.js";

const config = { host: "db.nestdev.ru", port: 6432, database: "app", ssl: true };

test("строка подключения собирается с проверкой CA и экранирует пароль", () => {
  const url = clientDatabaseUrl(config, "tenant_x", "a/b+c=");
  assert.equal(
    url,
    "postgres://tenant_x:a%2Fb%2Bc%3D@db.nestdev.ru:6432/app" +
      "?sslmode=verify-full&sslrootcert=/workspace/.webnestdev-db-ca.crt",
  );
});

test("без TLS строка короче, но адрес тот же", () => {
  assert.equal(
    clientDatabaseUrl({ ...config, ssl: false }, "tenant_x", "password_password"),
    "postgres://tenant_x:password_password@db.nestdev.ru:6432/app",
  );
});

test("маска скрывает пароль и не содержит строки подключения", () => {
  const masked = maskClientDatabaseUrl(config, "tenant_x");
  assert.equal(masked, "postgres://tenant_x:***@db.nestdev.ru:6432/app");
  assert.doesNotMatch(masked, /sslmode/);
});

function tenantRow(accountId: string, schema: string) {
  return { account_id: accountId, schema_name: schema, role_name: schema, quota_bytes: "1024", read_only: false };
}

/** Учётная таблица из двух баз: у первой падает замер размера, как в проде 03:15. */
function quotaDb(failSchema: string): SqlExecutor {
  return {
    query: async (sql, values) => {
      if (sql === LIST_TENANTS_SQL) {
        return { rows: [tenantRow("user-a", "tenant_a"), tenantRow("user-b", "tenant_b")] };
      }
      if (sql === SCHEMA_SIZE_SQL) {
        if (values?.[0] === failSchema) throw new Error("permission denied for sequence orders_id_seq");
        return { rows: [{ bytes: "10" }] };
      }
      return { rows: [] };
    },
  };
}

test("сбой одной базы не обрывает проверку квот остальных", async () => {
  const summary = await applyClientDatabaseQuotas(async () => "free" as PlanId, { db: quotaDb("tenant_a") });

  assert.equal(summary.checked, 2);
  assert.deepEqual(summary.results.map(item => item.accountId), ["user-b"]);
  assert.equal(summary.failures.length, 1);
  assert.equal(summary.failures[0]?.accountId, "user-a");
  assert.match(summary.failures[0]?.error ?? "", /orders_id_seq/);
});

test("неизвестный тариф не считается ошибкой базы: квота free применяется как прежде", async () => {
  const plans: string[] = [];
  const summary = await applyClientDatabaseQuotas(
    async accountId => {
      plans.push(accountId);
      throw new Error("аккаунт не найден");
    },
    { db: quotaDb("") },
  );

  assert.deepEqual(plans, ["user-a", "user-b"]);
  assert.equal(summary.failures.length, 0);
  assert.equal(summary.results.length, 2);
});
