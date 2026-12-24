import { readFileSync, statSync } from "node:fs";
import { CLIENT_DB_CA_DEFAULT_FILE } from "../../database/client-db/config.js";

/**
 * Данные клиентской БД для облачного вызова функции.
 *
 * В локальном Docker функция ходит в PgBouncer по приватному адресу 10.0.0.x и видит CA
 * по пути `/workspace/.webnestdev-db-ca.crt`. В Yandex Cloud Functions приватный адрес
 * недоступен, а файла CA нет. Поэтому в конверт вызова добавляются:
 *  - `CLIENT_DB_PUBLIC_HOST` — публичный адрес PgBouncer с TLS (db.nestdev.ru);
 *  - `CLIENT_DB_CA_PEM_B64` — публичный CA (не секрет).
 * Адаптер в облаке подставляет хост в `DATABASE_URL` и пишет CA в `/tmp`. Сама строка
 * подключения не копируется и не логируется; без `DATABASE_URL` ничего не добавляется.
 */

export type CloudDatabaseEnvOptions = {
  /** Публичный хост PgBouncer; пусто — хост в DATABASE_URL не меняется. */
  host?: string;
  /** Путь к публичному CA клиентской БД в контейнере API. */
  caFile?: string;
};

let caCache: { path: string; stamp: string; pem: string } | null = null;

function readCaPem(file: string): string | null {
  if (!file) return null;
  try {
    const info = statSync(file);
    const stamp = info.mtimeMs.toFixed(3) + ":" + info.size;
    if (caCache?.path === file && caCache.stamp === stamp) return caCache.pem;
    const pem = readFileSync(file, "utf8");
    if (!pem.includes("BEGIN CERTIFICATE")) return null;
    caCache = { path: file, stamp, pem };
    return pem;
  } catch {
    return null;
  }
}

export function cloudDatabaseEnv(
  input: Record<string, string> | undefined,
  options: CloudDatabaseEnvOptions = {},
): Record<string, string> | undefined {
  if (!input?.DATABASE_URL) return input;
  const output = { ...input };
  const host = (options.host ?? "").trim();
  if (host) output.CLIENT_DB_PUBLIC_HOST = host;
  const pem = readCaPem((options.caFile ?? "").trim() || CLIENT_DB_CA_DEFAULT_FILE);
  if (pem) output.CLIENT_DB_CA_PEM_B64 = Buffer.from(pem, "utf8").toString("base64");
  return output;
}
