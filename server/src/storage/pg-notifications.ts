import { Client } from "pg";
import { isPostgresEnabled } from "./pg.js";

/**
 * Слушатель LISTEN/NOTIFY для межпроцессной инвалидации.
 *
 * Это отдельное долгоживущее соединение, а не клиент из pool: `LISTEN` привязан к сессии,
 * и pool мог бы отдать следующий запрос уже другому соединению. PostgreSQL — не очередь
 * задач: уведомление не сохраняется, если слушатель был отключён. Поэтому кеш всё равно
 * ограничен TTL, а этот слой только сокращает окно старого ответа.
 */

export type PostgresNotificationLogger = (level: "info" | "warn", message: string) => void;

export type PostgresNotificationHandle = {
  channel: string;
  close: () => Promise<void>;
};

/**
 * Состояние слушателя для /health.
 *
 * Счётчик переподключений — единственный видимый след тихого обрыва: LISTEN привязан к сессии,
 * и после разрыва уведомления теряются, пока слушатель не подключится заново. Раньше это было
 * видно только в логах, то есть нигде: кеш продолжал отдавать старые ответы до истечения TTL,
 * и отличить «редкая инвалидация» от «слушатель умер» было нельзя.
 */
export type PostgresNotificationStats = {
  channel: string;
  /** Успешных подключений с момента старта процесса (первое тоже считается). */
  connections: number;
  /** Из них — восстановление после обрыва. */
  reconnects: number;
  lastError: string | null;
  lastReconnectAt: string | null;
};

let currentStats: PostgresNotificationStats | null = null;

/** Слушает ли этот процесс канал и сколько раз переподключался; `null` — не слушает. */
export function postgresNotificationStats(): PostgresNotificationStats | null {
  return currentStats;
}

export type PostgresNotificationOptions = {
  channel: string;
  onPayload: (payload: string) => void;
  connectionString?: string;
  log?: PostgresNotificationLogger;
  reconnectDelayMs?: number;
  /** Как часто проверять LISTEN-соединение запросом `SELECT 1`; по умолчанию 5 минут. */
  keepAliveMs?: number;
};

/** Имя канала — SQL-идентификатор, а не пользовательская строка. */
export function assertNotificationChannel(channel: string) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(channel)) {
    throw new Error("Некорректное имя канала PostgreSQL: " + channel);
  }
  return channel;
}

/**
 * Подключается и начинает слушать канал. Первое подключение ошибкой возвращается
 * вызывающему; после успешного старта обрыв переподключается в фоне.
 */
export async function listenPostgresNotifications(
  options: PostgresNotificationOptions,
): Promise<PostgresNotificationHandle | null> {
  if (!isPostgresEnabled()) return null;
  const connectionString = options.connectionString ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required for PostgreSQL notifications");
  const channel = assertNotificationChannel(options.channel);
  const log = options.log ?? (() => undefined);
  const reconnectDelayMs = Math.max(1_000, options.reconnectDelayMs ?? 5_000);
  const keepAliveMs = Math.max(1_000, options.keepAliveMs ?? 5 * 60_000);

  let stopped = false;
  let ready = false;
  let client: Client | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let keepAliveTimer: NodeJS.Timeout | null = null;
  let connections = 0;
  let reconnects = 0;
  let lastError: string | null = null;
  let lastReconnectAt: string | null = null;

  const publishStats = () => {
    currentStats = { channel, connections, reconnects, lastError, lastReconnectAt };
  };

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect().catch(error => {
        log("warn", "function cache invalidation reconnect failed: " + errorMessage(error));
        scheduleReconnect();
      });
    }, reconnectDelayMs);
    reconnectTimer.unref();
  };

  const stopKeepAlive = () => {
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
  };

  // LISTEN — долгоживущая сессия без запросов. HAProxy/PgBouncer закрывают её по idle-таймауту
  // (наблюдалось ровно через час), после чего кеш терял уведомления до реконнекта. TCP keepalive
  // помогает только на прямом соединении, поэтому раз в 5 минут шлём лёгкий `SELECT 1`: он
  // держит сессию живой и заодно обнаруживает мёртвое соединение раньше пользователя.
  const startKeepAlive = (current: Client) => {
    stopKeepAlive();
    keepAliveTimer = setInterval(() => {
      if (stopped || client !== current) return;
      void current.query("SELECT 1").catch(error => {
        if (stopped || client !== current) return;
        stopKeepAlive();
        lastError = errorMessage(error);
        publishStats();
        log("warn", "function cache invalidation keepalive failed: " + errorMessage(error));
        client = null;
        void current.end().catch(() => undefined);
        if (ready) scheduleReconnect();
      });
    }, keepAliveMs);
    keepAliveTimer.unref();
  };

  const connect = async () => {
    if (stopped) return;
    const current = new Client({
      connectionString,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });
    client = current;
    current.on("notification", message => {
      if (message.channel !== channel) return;
      const payload = message.payload?.trim();
      if (!payload || payload.includes("\0") || payload.length > 200) return;
      try {
        options.onPayload(payload);
      } catch (error) {
        log("warn", "function cache invalidation handler failed: " + errorMessage(error));
      }
    });
    current.on("error", error => {
      if (client !== current) return;
      stopKeepAlive();
      lastError = errorMessage(error);
      publishStats();
      log("warn", "function cache invalidation connection error: " + errorMessage(error));
    });
    current.on("end", () => {
      if (client === current) {
        stopKeepAlive();
        client = null;
      }
      if (ready) scheduleReconnect();
    });
    try {
      await current.connect();
      await current.query(`LISTEN "${channel}"`);
      const reconnected = ready || connections > 0;
      ready = true;
      connections += 1;
      if (reconnected) {
        reconnects += 1;
        lastReconnectAt = new Date().toISOString();
      }
      publishStats();
      log("info", "function cache invalidation listening on " + channel);
      startKeepAlive(current);
    } catch (error) {
      if (client === current) {
        stopKeepAlive();
        client = null;
      }
      await current.end().catch(() => undefined);
      if (!ready) throw error;
      lastError = errorMessage(error);
      publishStats();
      log("warn", "function cache invalidation reconnect failed: " + errorMessage(error));
      scheduleReconnect();
    }
  };

  await connect();

  return {
    channel,
    close: async () => {
      stopped = true;
      currentStats = null;
      stopKeepAlive();
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const current = client;
      client = null;
      if (current) await current.end().catch(() => undefined);
    },
  };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
