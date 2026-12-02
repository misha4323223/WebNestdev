import { Pool } from "pg";

/**
 * «Длинная» полоса соединений PostgreSQL.
 *
 * Пул API держит `statement_timeout` 30 с: зависший запрос не должен занимать слот, пока
 * пользователь ждёт ответ. Но часть работы легитимно дольше — миграции, отчёты админки по
 * растущим таблицам, пакетные проходы по всей таблице. Поднимать общий таймаут нельзя: он
 * превращается из тормоза на один запрос в тормоз на всё API и прячет настоящую причину
 * (медленный запрос вместо нехватки ёмкости).
 *
 * Поэтому у платформы две полосы:
 *
 * - **API** — `PG_POOL_MAX` соединений (20) и `PG_STATEMENT_TIMEOUT_MS` (30 с), обслуживает
 *   запросы пользователей;
 * - **длинная** — `PG_LONG_POOL_MAX` соединений (2) и `PG_LONG_STATEMENT_TIMEOUT_MS` (5 минут),
 *   `application_name=webnestdev-long`. Долгий запрос не может занять слот API, а его предел
 *   видно в `pg_stat_activity` по имени.
 *
 * `0` в `PG_LONG_STATEMENT_TIMEOUT_MS` означает «без предела». Так делают только операции,
 * которые сами следят за временем (миграции, у них таймаут снимается на транзакцию). Для
 * отчётов предел нужен: «без предела» на общей полосе возвращает ровно ту проблему, ради
 * которой таймаут вводился.
 */

export type LongPoolConfig = {
  max: number;
  connectionTimeoutMillis: number;
  idleTimeoutMillis: number;
  statement_timeout: number;
  application_name: string;
};

export const LONG_POOL_DEFAULTS = {
  max: 2,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
  // 5 минут: столько может идти отчёт по таблице, которая выросла на порядок.
  statement_timeout: 300_000,
} as const;

/** Число из env с проверкой: опечатка должна остановить старт, а не менять лимит тихо. */
function integer(raw: string | undefined, fallback: number, min: number, max: number, name: string): number {
  const text = raw?.trim();
  if (!text) return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} должен быть целым числом от ${min} до ${max}, получено "${text}"`);
  }
  return value;
}

export function longPoolConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LongPoolConfig {
  return {
    max: integer(env.PG_LONG_POOL_MAX, LONG_POOL_DEFAULTS.max, 1, 20, "PG_LONG_POOL_MAX"),
    connectionTimeoutMillis: integer(env.PG_CONNECT_TIMEOUT_MS, LONG_POOL_DEFAULTS.connectionTimeoutMillis, 500, 60_000, "PG_CONNECT_TIMEOUT_MS"),
    idleTimeoutMillis: integer(env.PG_IDLE_TIMEOUT_MS, LONG_POOL_DEFAULTS.idleTimeoutMillis, 1_000, 600_000, "PG_IDLE_TIMEOUT_MS"),
    statement_timeout: integer(
      env.PG_LONG_STATEMENT_TIMEOUT_MS,
      LONG_POOL_DEFAULTS.statement_timeout,
      0,
      3_600_000,
      "PG_LONG_STATEMENT_TIMEOUT_MS",
    ),
    // Отдельное имя: в pg_stat_activity сразу видно, что запрос идёт по длинной полосе.
    application_name: "webnestdev-long",
  };
}

/**
 * Пул длинных операций. Создаётся лениво на процесс и живёт рядом с API-пулом.
 * Обработчик `error` обязателен: ошибка простаивающего соединения приходит событием и без
 * него завершает процесс.
 */
export function createLongPool(connectionString: string, config: LongPoolConfig = longPoolConfigFromEnv()): Pool {
  const pool = new Pool({ connectionString, ...config, max: config.max });
  pool.on("error", error => {
    console.warn("[pg-long] простаивающее соединение закрылось с ошибкой: " + error.message);
  });
  return pool;
}
