import { clientDatabaseConfig } from "./config.js";
import { adminExecutor } from "./service.js";

/**
 * Живая проверка административного подключения к клиентской базе.
 *
 * Появилась из-за случая 03–04.12.2026: TLS у PgBouncer включили, админский пул об этом не знал,
 * и выдача баз вместе с ночной проверкой квот падали молча — таймер оставался `active`, а
 * единственным следствием была строка в журнале. Внутренний `/api/health` теперь отвечает
 * `clientDatabase.ok=false` с текстом ошибки.
 *
 * Наружу этот блок не отдаётся: `/api/health` показывает подробности только внутренним адресам.
 */
export async function clientDatabaseHealth() {
  let config;
  try {
    config = clientDatabaseConfig();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { enabled: false, ok: false, error: message.slice(0, 200) };
  }
  if (!config) return { enabled: false, ok: true };
  try {
    await adminExecutor(config).query("select 1 as ok");
    return { enabled: true, ok: true, tls: config.ssl };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { enabled: true, ok: false, tls: config.ssl, error: message.slice(0, 200) };
  }
}
