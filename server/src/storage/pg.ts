import path from "node:path";
import { Pool } from "pg";
import { acquireStorageInitLock } from "./init-lock.js";
import type { SchemaContext } from "./queryable.js";
import { MIGRATIONS, SCHEMA_VERSION } from "./schema/migrations.js";
import { applyPendingMigrations, poolMigrationTarget } from "./schema/runner.js";
import { poolConfigFromEnv } from "./pool-config.js";
import { createLongPool } from "./long-pool.js";

/**
 * PostgreSQL storage backend — API-совместим с прежним YDB-модулем.
 *
 * Потребители используют:
 *   const [rows] = await ydbQuery()<T>`SELECT ...`   — generic call, T = тип результата (обычно Array<Row>)
 *   ydbQuery().identifier(tableName)
 *   ydbQuery().transaction(opts, async tx => { await tx`INSERT ...` })
 *   isYdbEnabled() / initializeStorage() / closeStorage()
 */

const mode = process.env.WEBNESTDEV_STORAGE ?? (process.env.NODE_ENV === "production" ? "postgres" : "json");
const connectionString = process.env.DATABASE_URL;

let pool: Pool | null = null;
// Длинная полоса (storage/long-pool.ts): долгие операции не занимают слоты API-пула.
let longLane: Pool | null = null;
let initialization: Promise<void> | null = null;

/** Имя таблицы с префиксом */
export function getTable(name: string): string {
  const prefix = (process.env.PG_TABLE_PREFIX ?? "webnestdev").replace(/[^A-Za-z0-9_]/g, "_");
  return `${prefix}_${name}`;
}

/** Совместимость: isYdbEnabled() → postgres mode */
export function isYdbEnabled(): boolean {
  return mode === "postgres";
}

/**
 * Сколько соединений занято в пулах. Нужно `/metrics`: без этих чисел исчерпание пула видно
 * только по 500-м в ответе, а причина (ждём слот или пул полон) остаётся неизвестной.
 * `null` — пул ещё не создан (JSON-режим или старт до инициализации).
 */
export function poolStats() {
  const lane = (target: Pool | null) =>
    target ? { total: target.totalCount, idle: target.idleCount, waiting: target.waitingCount } : null;
  return { api: lane(pool), long: lane(longLane) };
}

/**
 * Проверка до старта сервера. Неизвестное значение `WEBNESTDEV_STORAGE` (например старый
 * `ydb`) раньше лишь печаталось в лог: сервер продолжал работать и писал JSON-файлы, а
 * оператор считал, что данные в базе. Ошибка на старте лучше тихой подмены хранилища.
 */
export function assertStorageConfigured(configured: string = mode, connection: string | undefined = connectionString): void {
  if (configured !== "json" && configured !== "postgres") {
    throw new Error(`WEBNESTDEV_STORAGE="${configured}" is not a known backend: use "json" or "postgres"`);
  }
  if (configured === "postgres" && !connection) {
    throw new Error("DATABASE_URL is required when WEBNESTDEV_STORAGE=postgres");
  }
}

/**
 * Which backend is actually live, for the startup line. A wrong WEBNESTDEV_STORAGE —
 * the old `ydb` value, for example — used to fail silently: the server kept running and
 * wrote JSON files while the operator believed the data was in a database. The returned
 * text says so out loud instead.
 */
export function describeStorage(): string {
  if (mode === "postgres") return "storage: postgres";
  const dir = process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev");
  const suffix = process.env.WEBNESTDEV_DATA_DIR ? "" : " (inside the working directory — set WEBNESTDEV_DATA_DIR so a redeploy keeps accounts and conversations)";
  if (mode === "json") return "storage: json files in " + dir + suffix;
  return "storage: WEBNESTDEV_STORAGE=" + mode + " is not a known backend (json | postgres) — using json files in " + dir + suffix;
}

// ─── Marker для безопасных идентификаторов ───────────────────────────────────

class Identifier {
  constructor(readonly value: string) {}
}

function safeIdentifier(name: string): Identifier {
  return new Identifier(name.replace(/"/g, '""'));
}

// ─── Типизация generic tagged-шаблона ────────────────────────────────────────

export interface YdbQueryTag {
  /**
   * Generic call signature: q<T>`SELECT ...` → Promise<[T]>
   * В рантайме T = Array<Row> (массив строк из QueryResult.rows).
   * `const [rows] = await q<T>\`...\`` → rows = T (массив строк).
   */
  <T = unknown>(strings: TemplateStringsArray, ...values: unknown[]): Promise<[T]>;
  identifier: (name: string) => Identifier;
  transaction: (opts: Record<string, unknown>, cb: (tx: YdbQueryTag) => Promise<void>) => Promise<void>;
}

// ─── Сборка параметризованного SQL ────────────────────────────────────────────

function buildSql(strings: TemplateStringsArray, values: unknown[]): { sql: string; params: unknown[] } {
  let sql = "";
  const params: unknown[] = [];
  for (let i = 0; i < strings.length; i++) {
    sql += strings[i];
    if (i < values.length) {
      const v = values[i];
      if (v instanceof Identifier) {
        sql += `"${v.value}"`;
      } else {
        params.push(values[i] === undefined ? null : values[i]);
        sql += `$${params.length}`;
      }
    }
  }
  // В YDB-коде пустая строка записывается как "" (две двойные кавычки).
  // В PostgreSQL "" — это пустой идентификатор (ошибка).
  // Конвертируем все "" → '' (пустая строка в PG).
  // Не затрагивает нормальные идентификаторы вида "tableName".
  const finalSql = sql.trim().replace(/""/g, "''");
  return { sql: finalSql, params };
}

// ─── Конвертация UPSERT (YDB) → INSERT ... ON CONFLICT (PostgreSQL) ─────────

/** PK по имени таблицы (без префикса) — бьётся с DDL выше */
const PK_BY_TABLE: Record<string, string[]> = {
  users: ["id"],
  email_verifications: ["user_id"],
  password_resets: ["user_id"],
  phone_accounts: ["phone"],
  yandex_accounts: ["yandex_id"],
  vk_accounts: ["vk_id"],
  sessions: ["id"],
  nodes: ["id"],
  projects: ["id"],
  conversations: ["id"],
  conversation_messages: ["conversation_id", "created_at", "message_id"],
  providers: ["project_id"],
  user_settings: ["user_id"],
  user_profiles: ["user_id"],
  usage_events: ["user_id", "usage_date", "event_id"],
  usage_counters: ["user_id", "usage_date", "kind"],
  project_counters: ["user_id"],
  model_usage: ["user_id", "usage_date", "run_id"],
  oauth_states: ["state"],
  github_connections: ["user_id"],
  gitlab_connections: ["user_id"],
  repo_connections: ["user_id", "provider"],
  database_connections: ["user_id"],
  yandex_connections: ["user_id"],
  cloud_connections: ["user_id", "provider"],
  domain_connections: ["user_id", "provider"],
  service_connections: ["user_id", "service"],
  project_sizes: ["project_id"],
  project_archives: ["project_id"],
  jobs: ["id"],
  rate_limits: ["key"],
  user_storage: ["user_id"],
  phone_consents: ["consent_id"],
  project_secrets: ["project_id"],
  secret_audit: ["id"],
  billing_payments: ["inv_id"],
  billing_subscriptions: ["user_id"],
  billing_counters: ["id"],
  credit_purchases: ["inv_id"],
  credit_ledger: ["id"],
};

/**
 * Сторы используют YDB-оператор `UPSERT INTO <t> (cols) VALUES (...)`.
 * PostgreSQL его не знает — превращаем в
 * `INSERT INTO <t> (cols) VALUES (...) ON CONFLICT (<pk>) DO UPDATE SET ...`.
 * Число $-параметров не меняется, порядок cols ↔ $N сохраняется.
 */
function upsertToInsert(sql: string): string {
  const t = sql.trim();
  if (!/^UPSERT\s+INTO/i.test(t)) return t;
  const m = t.match(/^UPSERT\s+INTO\s+"?([\w]+)"?\s*\(([^)]*)\)\s*VALUES\s*\(([^)]*)\)\s*$/i);
  if (!m) return t;

  const rawTable = m[1];
  const prefix = (process.env.PG_TABLE_PREFIX ?? "webnestdev").replace(/[^A-Za-z0-9_]/g, "_");
  const baseName = rawTable.startsWith(prefix + "_") ? rawTable.slice(prefix.length + 1) : rawTable;
  const pkCols = PK_BY_TABLE[baseName] ?? [];

  const cols = m[2].split(",").map((s) => s.trim()).filter(Boolean);
  const vals = m[3].split(",").map((s) => s.trim());

  const conflict = `ON CONFLICT (${pkCols.map((c) => `"${c}"`).join(", ")})`;
  const updateCols = cols
    .map((c, i) => ({ c, v: vals[i] ?? "$0" }))
    .filter((o) => !pkCols.includes(o.c));

  let out = `INSERT INTO "${rawTable}" (${cols.join(", ")}) VALUES (${vals.join(", ")})`;
  if (updateCols.length > 0) {
    out += ` ${conflict} DO UPDATE SET ${updateCols.map((o) => `"${o.c}"=${o.v}`).join(", ")}`;
  } else {
    out += ` ${conflict} DO NOTHING`;
  }
  return out;
}

// ─── Создание tagged-объекта ─────────────────────────────────────────────────

type Executor = (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }>;

function createTaggedQuery(executor: Executor): YdbQueryTag {
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const { sql, params } = buildSql(strings, values);
    return executor(upsertToInsert(sql), params).then(result => [result.rows] as [unknown]);
  };
  tag.identifier = safeIdentifier;
  tag.transaction = async (_opts: Record<string, unknown>, cb: (tx: YdbQueryTag) => Promise<void>) => {
    if (!pool) throw new Error("PostgreSQL pool is not initialized");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const txExecutor: Executor = (sql, params) => client.query(sql, params);
      const tx = createTaggedQuery(txExecutor);
      await cb(tx);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  };
  return tag as unknown as YdbQueryTag;
}

/** Возвращает tagged-шаблон, привязанный к общему pool */
export function ydbQuery(): YdbQueryTag {
  if (!pool) throw new Error("PostgreSQL pool is not initialized");
  return createTaggedQuery((sql, params) => pool!.query(sql, params));
}

/**
 * Tagged-шаблон длинной полосы: для запросов, которые легитимно идут дольше таймаута API
 * (отчёты админки по растущим таблицам, пакетные проходы). Предел у полосы свой —
 * `PG_LONG_STATEMENT_TIMEOUT_MS`, и он не поднимает лимит обычных запросов.
 */
export function longQuery(): YdbQueryTag {
  if (!longLane) throw new Error("PostgreSQL long lane is not initialized");
  return createTaggedQuery((sql, params) => longLane!.query(sql, params));
}

/**
 * Advisory-лок PostgreSQL на всё время обхода. Нужен там, где работу делает только одна
 * реплика: сверка размеров хранилища иначе запускалась бы на каждой и одновременно, а две
 * сверки одного каталога бессмысленно тратят диск и дают разные числа в ответе.
 *
 * Возвращает null, если лок уже занят другой репликой (или база не инициализирована) —
 * это не ошибка, а «работу уже делает кто-то другой». Лок висит на выделенном соединении и
 * снимается в finally, поэтому падение обхода не оставляет его навсегда.
 */
export async function withAdvisoryLock<T>(name: string, action: () => Promise<T>): Promise<T | null> {
  if (!pool) return null;
  const client = await pool.connect();
  try {
    const result = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked",
      [name],
    );
    if (!result.rows[0]?.locked) return null;
    try {
      return await action();
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [name]).catch(() => undefined);
    }
  } finally {
    client.release();
  }
}

// ─── Инициализация ────────────────────────────────────────────────────────────

export async function initializeStorage(): Promise<void> {
  if (!isYdbEnabled()) return;
  if (initialization) return initialization;
  initialization = (async () => {
    if (!connectionString) {
      throw new Error("DATABASE_URL is required when WEBNESTDEV_STORAGE=postgres");
    }
    const settings = poolConfigFromEnv();
    pool = new Pool({ connectionString, ...settings });
    longLane = createLongPool(connectionString);
    // Ошибка простаивающего соединения (перезапуск базы, обрыв сети) приходит событием:
    // без обработчика Node завершает процесс.
    pool.on("error", error => {
      console.warn("[pg] простаивающее соединение закрылось с ошибкой: " + error.message);
    });
    const test = await pool.query("SELECT 1");
    if (!test.rows.length) throw new Error("PostgreSQL connection failed");

    // DDL выполняет один процесс за раз (storage/init-lock.ts). Без этого две реплики API,
    // стартующие одновременно, проходят миграции параллельно: сегодняшние `IF NOT EXISTS`
    // это обычно переживают, но будущие constraint-ы и переименования — нет.
    const initLock = await acquireStorageInitLock(pool);
    try {

    const ctx: SchemaContext = {
      table: name => `"${safeIdentifier(getTable(name)).value}"`,
      raw: name => getTable(name),
    };
    const migrationsTable = `"${safeIdentifier(getTable("schema_migrations")).value}"`;
    // DDL выполняется один раз на версию и внутри транзакции: неудачная миграция не оставляет
    // половину изменений, а повторный старт её просто повторит.
    // Миграции — заведомо долгая работа (CREATE INDEX, ALTER TABLE на большой таблице),
    // поэтому идут по длинной полосе: слоты API в это время свободны для запросов.
    const applied = await applyPendingMigrations(
      poolMigrationTarget(longLane),
      migrationsTable,
      [...MIGRATIONS],
      ctx,
      line => console.log("[pg] " + line),
    );
    console.log(
      applied.length
        ? "[pg] storage initialized: all tables ready (schema v" + SCHEMA_VERSION + ")"
        : "[pg] схема v" + SCHEMA_VERSION + " уже применена: DDL пропущен",
    );
    } finally {
      await initLock.release();
    }
  })().catch((error) => {
    initialization = null;
    pool = null;
    void longLane?.end().catch(() => undefined);
    longLane = null;
    throw error;
  });
  return initialization;
}

export async function closeStorage(): Promise<void> {
  const current = pool;
  const lane = longLane;
  pool = null;
  longLane = null;
  initialization = null;
  await Promise.all([current?.end(), lane?.end()]);
}
