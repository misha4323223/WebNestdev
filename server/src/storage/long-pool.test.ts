import assert from "node:assert/strict";
import test from "node:test";
import { createLongPool, LONG_POOL_DEFAULTS, longPoolConfigFromEnv } from "./long-pool.js";

test("настройки длинной полосы по умолчанию: 2 соединения и 5 минут", () => {
  const config = longPoolConfigFromEnv({});
  assert.equal(config.max, LONG_POOL_DEFAULTS.max);
  assert.equal(config.max, 2);
  assert.equal(config.statement_timeout, 300_000);
  assert.equal(config.application_name, "webnestdev-long");
  // Полосы должны различаться в pg_stat_activity, иначе долгий запрос не отличить от обычного.
  assert.notEqual(config.application_name, "webnestdev-api");
});

test("длинная полоса настраивается отдельными переменными", () => {
  const config = longPoolConfigFromEnv({
    PG_LONG_POOL_MAX: "1",
    PG_LONG_STATEMENT_TIMEOUT_MS: "900000",
    PG_CONNECT_TIMEOUT_MS: "2000",
  });
  assert.equal(config.max, 1);
  assert.equal(config.statement_timeout, 900_000);
  assert.equal(config.connectionTimeoutMillis, 2_000);
});

test("0 снимает предел запроса: это разрешено только длинной полосе", () => {
  assert.equal(longPoolConfigFromEnv({ PG_LONG_STATEMENT_TIMEOUT_MS: "0" }).statement_timeout, 0);
});

test("нечисловое или выходящее за границы значение останавливает старт", () => {
  assert.throws(() => longPoolConfigFromEnv({ PG_LONG_POOL_MAX: "два" }), /PG_LONG_POOL_MAX/);
  assert.throws(() => longPoolConfigFromEnv({ PG_LONG_POOL_MAX: "0" }), /PG_LONG_POOL_MAX/);
  assert.throws(() => longPoolConfigFromEnv({ PG_LONG_POOL_MAX: "21" }), /PG_LONG_POOL_MAX/);
  assert.throws(() => longPoolConfigFromEnv({ PG_LONG_STATEMENT_TIMEOUT_MS: "-1" }), /PG_LONG_STATEMENT_TIMEOUT_MS/);

});

test("пул создаётся с настройками полосы и не подключается сразу", async () => {
  const pool = createLongPool("postgres://user:pass@127.0.0.1:1/none", longPoolConfigFromEnv({ PG_LONG_POOL_MAX: "3" }));
  try {
    assert.equal(pool.options.max, 3);
    assert.equal(pool.totalCount, 0);
  } finally {
    await pool.end();
  }
});
