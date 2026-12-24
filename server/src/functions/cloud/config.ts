import { CLIENT_DB_CA_DEFAULT_FILE } from "../../database/client-db/config.js";
import { getPlatformEnv } from "../../platform/platform-env.js";

/**
 * Настройки облачного исполнителя функций (Yandex Cloud Functions).
 *
 * По умолчанию всё выключено: `YANDEX_FUNCTIONS_ENABLED=0` — функции сайтов идут через
 * локальные Docker-контейнеры, как раньше. Включение — `1` (на пилоте вместе со списком
 * сайтов `YANDEX_FUNCTIONS_SITE_SLUGS`). Значения читаются через `getPlatformEnv`:
 * ключ из панели «Ключи сервера» важнее переменной окружения и применяется без перезапуска.
 */

export type CloudFunctionsConfig = {
  enabled: boolean;
  folderId: string;
  /** Авторизованный ключ сервисного аккаунта: JSON строкой или путём к файлу. */
  saKey?: string;
  saKeyFile?: string;
  /** Бакет для ZIP-пакетов; пусто — берётся PLATFORM_S3_BUCKET. */
  bucket: string;
  /** Префикс объектов пакетов внутри бакета. */
  prefix: string;
  /** Allowlist сайтов по slug; пустой список при включённом облаке — все сайты. */
  siteSlugs: string[];
  /** При сбое облака (сеть/5xx) пробовать локальный Docker-бандл, пока он лежит в релизе. */
  fallbackLocal: boolean;
  /** Публичный хост PgBouncer для облачных функций (TLS verify-full); по умолчанию db.nestdev.ru. */
  dbPublicHost?: string;
  /** Публичный CA клиентской БД в контейнере API: адаптер пишет его в /tmp облачной функции. */
  dbCaFile?: string;
};

function env(name: string) {
  return getPlatformEnv(name)?.trim() ?? "";
}

function flag(name: string, fallback: boolean) {
  const value = env(name).toLowerCase();
  if (!value) return fallback;
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

export function cloudFunctionsConfig(): CloudFunctionsConfig {
  return {
    enabled: flag("YANDEX_FUNCTIONS_ENABLED", false),
    folderId: env("YANDEX_FUNCTIONS_FOLDER_ID") || env("YANDEX_FOLDER_ID"),
    saKey: env("YANDEX_FUNCTIONS_SA_KEY") || undefined,
    saKeyFile: env("YANDEX_FUNCTIONS_SA_KEY_FILE") || undefined,
    bucket: env("YANDEX_FUNCTIONS_BUCKET") || env("PLATFORM_S3_BUCKET"),
    prefix: (env("YANDEX_FUNCTIONS_PREFIX") || "functions-packages").replace(/^\/+|\/+$/g, ""),
    siteSlugs: env("YANDEX_FUNCTIONS_SITE_SLUGS")
      .split(/[\s,]+/)
      .map(item => item.trim().toLowerCase())
      .filter(Boolean),
    fallbackLocal: flag("YANDEX_FUNCTIONS_FALLBACK_LOCAL", true),
    dbPublicHost: env("CLIENT_DB_CLOUD_HOST") || "db.nestdev.ru",
    dbCaFile: env("CLIENT_DB_CA_FILE") || CLIENT_DB_CA_DEFAULT_FILE,
  };
}

/** Нужно ли этому сайту публиковать релиз в облако и вызывать функции из облака. */
export function cloudFunctionsSiteEnabled(slug: string, config: CloudFunctionsConfig = cloudFunctionsConfig()) {
  if (!config.enabled) return false;
  if (!config.siteSlugs.length) return true;
  return config.siteSlugs.includes(slug.trim().toLowerCase());
}
