/**
 * Настройки клиентской базы платформы.
 *
 * Фича выключена, пока не заданы оба адреса: административная строка подключения и адрес,
 * который получат проекты. Так выкатка без подготовленного инстанса не ломает ничего и не
 * начинает выдавать клиентам `DATABASE_URL`, ведущий в пустоту.
 *
 * `CLIENT_DB_ADMIN_URL` — секрет: он содержит пароль администратора схем и никогда не попадает
 * ни в ответы API, ни в журнал. В лог выводится только `describeClientDatabase()`.
 *
 * TLS к PgBouncer включается явно (`CLIENT_DB_SSL=1`) после `deploy/ha/client-db/install.sh`:
 * он настраивает `client_tls_sslmode` и кладёт копию публичного CA в каталог секретов API.
 * Строка проекта при этом содержит `sslmode=verify-full` и `sslrootcert`, а сам CA монтируется
 * в контейнер проекта (`runtime-ca.ts`). По умолчанию TLS выключен: иначе выкатка нового кода
 * сломала бы подключения проектов к PgBouncer, который ещё не принимает TLS.
 */
export type ClientDatabaseConfig = {
  /** Строка администратора (DDL): схема, роль, права. Не логируется и не отдаётся клиенту. */
  adminUrl: string;
  /** Хост в `DATABASE_URL` клиента — адрес PgBouncer, а не PostgreSQL. */
  host: string;
  port: number;
  /** Имя общей базы, в которой живут схемы аккаунтов. */
  database: string;
  /** TLS к PgBouncer: только по `CLIENT_DB_SSL=1`, после install.sh на нодах. */
  ssl: boolean;
  /** Копия публичного CA платформы, доступная контейнеру API (каталог секретов). */
  caFile: string;
};

/**
 * Путь CA внутри контейнера проекта. Он же попадает в `sslrootcert` строки подключения:
 * `pg-connection-string` 2.14 считает `sslmode=require`/`verify-full` проверкой цепочки, поэтому
 * без этого файла клиентское подключение не состоялось бы.
 */
export const CLIENT_DB_CA_CONTAINER_PATH = "/workspace/.webnestdev-db-ca.crt";
/** Копия публичного CA в каталоге секретов, смонтированном в API; её кладёт install.sh. */
export const CLIENT_DB_CA_DEFAULT_FILE = "/var/lib/webnestdev/secrets/pg-ca.crt";

function positiveInt(raw: string | undefined, fallback: number) {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 && value < 65_536 ? value : fallback;
}

/** Разбирает окружение. `null` — клиентская база на этой установке не включена. */
export function clientDatabaseConfig(env: NodeJS.ProcessEnv = process.env): ClientDatabaseConfig | null {
  const adminUrl = (env.CLIENT_DB_ADMIN_URL ?? "").trim();
  const host = (env.CLIENT_DB_PUBLIC_HOST ?? "").trim();
  if (!adminUrl || !host) return null;
  if (!/^postgres(ql)?:\/\//i.test(adminUrl)) {
    throw new Error("CLIENT_DB_ADMIN_URL должен начинаться с postgres:// или postgresql://");
  }
  if (/[\s/]/.test(host)) throw new Error("CLIENT_DB_PUBLIC_HOST — это имя хоста без схемы и пути");
  return {
    adminUrl,
    host,
    port: positiveInt(env.CLIENT_DB_PORT, 6432),
    database: (env.CLIENT_DB_NAME ?? "").trim() || "app",
    // TLS — только явно: `CLIENT_DB_SSL=1` вместе с PgBouncer, который уже принимает TLS.
    ssl: (env.CLIENT_DB_SSL ?? "").trim() === "1",
    caFile: (env.CLIENT_DB_CA_FILE ?? "").trim() || CLIENT_DB_CA_DEFAULT_FILE,
  };
}

/** Строка для старта сервера: без пароля и без полной строки подключения. */
export function describeClientDatabase(config: ClientDatabaseConfig | null): string {
  if (!config) return "клиентская база: выключена (нет CLIENT_DB_ADMIN_URL/CLIENT_DB_PUBLIC_HOST)";
  return "клиентская база: " + config.host + ":" + config.port + "/" + config.database +
    (config.ssl ? ", TLS с проверкой CA" : ", без TLS");
}

/**
 * Строка административного подключения с теми же TLS-параметрами, что у строки проекта.
 *
 * С 03.12.2026 PgBouncer клиентской базы работает в `client_tls_sslmode = require`, а
 * `CLIENT_DB_ADMIN_URL` на нодах остался без `sslmode`. Пул администратора падал на
 * «SSL required»: выдача баз и ночная проверка квот не работали, хотя таймер показывал
 * `active`. Параметры дописываются здесь, а не в env-файле каждой ноды: иначе следующий
 * такой разрыв снова окажется только на одной машине.
 */
export function adminConnectionString(config: ClientDatabaseConfig): string {
  if (/[?&]sslmode=/.test(config.adminUrl)) return config.adminUrl;
  const base = adminUrlWithNodeHost(config.adminUrl, config);
  if (!config.ssl) return base;
  const separator = base.includes("?") ? "&" : "?";
  return base + separator + "sslmode=verify-full&sslrootcert=" + config.caFile;
}

/**
 * Адрес PgBouncer в `CLIENT_DB_ADMIN_URL` — старый приватный IP ноды (на node-3 это
 * `10.0.0.4`). Порт 6432 между ВМ закрыт, поэтому строку без явного `sslmode` переводим на
 * `config.host` этой ноды: локальный IP на node-1/node-2 или `db.nestdev.ru` на node-3.
 * Строку с явным `sslmode` не трогаем (её могли настроить осознанно).
 */
function adminUrlWithNodeHost(adminUrl: string, config: ClientDatabaseConfig): string {
  let url: URL;
  try {
    url = new URL(adminUrl);
  } catch {
    return adminUrl;
  }
  if (!/^postgres(ql)?:$/i.test(url.protocol)) return adminUrl;
  if (url.port !== String(config.port)) return adminUrl;
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname);
  if (!local || url.hostname === config.host) return adminUrl;
  url.hostname = config.host;
  return url.toString();
}
