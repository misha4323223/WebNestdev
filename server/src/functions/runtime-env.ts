import { CLIENT_DB_CA_CONTAINER_PATH, clientDatabaseConfig } from "../database/client-db/config.js";
import { productionEnvValues } from "../secrets/env-precedence.js";
import { loadStoredSecretValues } from "../secrets/secret-store.js";

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * Адрес PgBouncer в `DATABASE_URL` проекта указывает на ноду, где строку выдали.
 * Функции исполняются на ноде, куда пришёл запрос, а порт 6432 между ВМ закрыт сетью
 * MWS: чужой приватный IP в строке даёт таймаут подключения и «Превышено время
 * ожидания операции Docker». Платформенную строку (её видно по `sslrootcert` из CA)
 * переводим на `CLIENT_DB_PUBLIC_HOST` этой ноды: на node-1/node-2 это локальный
 * PgBouncer (сам смотрит на текущий primary, сертификат содержит IP ноды), на node-3 —
 * `db.nestdev.ru` (NLB перед PgBouncer node-1/node-2, SAN `db.nestdev.ru`).
 */
export function useLocalClientDatabaseHost(
  value: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const config = clientDatabaseConfig(env);
  if (!config) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (!/^postgres(ql)?:$/i.test(url.protocol)) return value;
  if (url.searchParams.get("sslrootcert") !== CLIENT_DB_CA_CONTAINER_PATH) return value;
  if (url.port && url.port !== String(config.port)) return value;
  if (url.hostname === config.host || !IPV4.test(url.hostname)) return value;
  url.hostname = config.host;
  return url.toString();
}

/**
 * Окружение проекта для опубликованных функций и фоновых заданий.
 *
 * Секреты лежат в зашифрованном хранилище и передаются только на invocation: в артефакт
 * релиза они не попадают. Порядок и состав файлов — общий с публикацией
 * (`env-precedence.ts`), поэтому значение, которое сборка видит как production, функция
 * получает тем же. Секреты, добавленные после публикации, подхватываются со следующего
 * вызова без перевыпуска релиза.
 */
export async function projectFunctionEnv(projectId: string): Promise<Record<string, string>> {
  const files = await loadStoredSecretValues(projectId).catch(() => null);
  const values = productionEnvValues(files);
  const databaseUrl = values.DATABASE_URL;
  if (typeof databaseUrl === "string") {
    const local = useLocalClientDatabaseHost(databaseUrl);
    if (local !== databaseUrl) values.DATABASE_URL = local;
  }
  return values;
}
