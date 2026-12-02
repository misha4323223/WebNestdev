import assert from "node:assert/strict";
import test from "node:test";
import { POOL_DEFAULTS, poolConfigFromEnv } from "./pool-config.js";

test("по умолчанию пул ограничен и у каждого соединения есть таймауты", () => {
  const config = poolConfigFromEnv({});
  assert.equal(config.max, POOL_DEFAULTS.max);
  assert.equal(config.connectionTimeoutMillis, POOL_DEFAULTS.connectionTimeoutMillis);
  assert.equal(config.idleTimeoutMillis, POOL_DEFAULTS.idleTimeoutMillis);
  assert.equal(config.statement_timeout, POOL_DEFAULTS.statement_timeout);
  assert.equal(config.idle_in_transaction_session_timeout, POOL_DEFAULTS.idle_in_transaction_session_timeout);
  assert.equal(config.application_name, "webnestdev-api");
  // Ноль или отрицательное значение отключили бы защиту — таких умолчаний быть не должно.
  assert.ok(config.statement_timeout > 0);
  assert.ok(config.idle_in_transaction_session_timeout > 0);
  assert.ok(config.connectionTimeoutMillis > 0);
});

test("env переопределяет размер пула и таймауты", () => {
  const config = poolConfigFromEnv({
    PG_POOL_MAX: "30",
    PG_CONNECT_TIMEOUT_MS: "2500",
    PG_IDLE_TIMEOUT_MS: "60000",
    PG_STATEMENT_TIMEOUT_MS: "10000",
    PG_IDLE_TX_TIMEOUT_MS: "8000",
  });
  assert.equal(config.max, 30);
  assert.equal(config.connectionTimeoutMillis, 2500);
  assert.equal(config.idleTimeoutMillis, 60000);
  assert.equal(config.statement_timeout, 10000);
  assert.equal(config.idle_in_transaction_session_timeout, 8000);
});

test("пустое значение env берётся по умолчанию", () => {
  assert.equal(poolConfigFromEnv({ PG_POOL_MAX: "  " }).max, POOL_DEFAULTS.max);
});

test("мусор в env останавливает старт с понятным сообщением", () => {
  assert.throws(() => poolConfigFromEnv({ PG_POOL_MAX: "много" }), /PG_POOL_MAX/);
  assert.throws(() => poolConfigFromEnv({ PG_POOL_MAX: "0" }), /PG_POOL_MAX/);
  assert.throws(() => poolConfigFromEnv({ PG_POOL_MAX: "1000" }), /PG_POOL_MAX/);
  assert.throws(() => poolConfigFromEnv({ PG_STATEMENT_TIMEOUT_MS: "0" }), /PG_STATEMENT_TIMEOUT_MS/);
  assert.throws(() => poolConfigFromEnv({ PG_CONNECT_TIMEOUT_MS: "10" }), /PG_CONNECT_TIMEOUT_MS/);
});

test("дробное значение не принимается как целое", () => {
  assert.throws(() => poolConfigFromEnv({ PG_POOL_MAX: "12.5" }), /PG_POOL_MAX/);
});
