/**
 * Настройки пула PostgreSQL.
 *
 * Пул один на процесс API и общий для всех маршрутов и прогонов агента: они
 * мультиплексируются через него, поэтому размер и таймауты задаются в одном месте и
 * проверяются при старте.
 *
 * Без `statement_timeout` зависший запрос (блокировка, запрос без индекса) занимает слот
 * навсегда, и десяти таких хватает, чтобы API перестал получать данные из базы. Без
 * `connectionTimeoutMillis` остальные запросы ждут освобождения слота молча, без ошибки.
 * `idle_in_transaction_session_timeout` закрывает транзакцию, забытую открытой.
 */

export type PoolConfig = {
  max: number;
  connectionTimeoutMillis: number;
  idleTimeoutMillis: number;
  statement_timeout: number;
  idle_in_transaction_session_timeout: number;
  application_name: string;
};

export const POOL_DEFAULTS = {
  max: 20,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
  statement_timeout: 30_000,
  idle_in_transaction_session_timeout: 15_000,
} as const;

/** Число из env с проверкой: опечатка в значении должна остановить старт, а не менять лимит тихо. */
function integer(raw: string | undefined, fallback: number, min: number, max: number, name: string): number {
  const text = raw?.trim();
  if (!text) return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} должен быть целым числом от ${min} до ${max}, получено "${text}"`);
  }
  return value;
}

export function poolConfigFromEnv(env: NodeJS.ProcessEnv = process.env): PoolConfig {
  return {
    max: integer(env.PG_POOL_MAX, POOL_DEFAULTS.max, 1, 100, "PG_POOL_MAX"),
    connectionTimeoutMillis: integer(
      env.PG_CONNECT_TIMEOUT_MS,
      POOL_DEFAULTS.connectionTimeoutMillis,
      500,
      60_000,
      "PG_CONNECT_TIMEOUT_MS",
    ),
    idleTimeoutMillis: integer(env.PG_IDLE_TIMEOUT_MS, POOL_DEFAULTS.idleTimeoutMillis, 1_000, 600_000, "PG_IDLE_TIMEOUT_MS"),
    statement_timeout: integer(
      env.PG_STATEMENT_TIMEOUT_MS,
      POOL_DEFAULTS.statement_timeout,
      1_000,
      600_000,
      "PG_STATEMENT_TIMEOUT_MS",
    ),
    idle_in_transaction_session_timeout: integer(
      env.PG_IDLE_TX_TIMEOUT_MS,
      POOL_DEFAULTS.idle_in_transaction_session_timeout,
      1_000,
      600_000,
      "PG_IDLE_TX_TIMEOUT_MS",
    ),
    // Видно в pg_stat_activity: по этому имени считается, сколько соединений держит API.
    application_name: "webnestdev-api",
  };
}
