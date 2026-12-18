import type { PushTopic } from "./push-store.js";

/**
 * Отправка сообщений через Expo Push API.
 *
 * Expo принимает JSON-массив до 100 сообщений и возвращает тикеты в том же порядке. Ошибки
 * конкретного устройства приходят в тикете (`DeviceNotRegistered`), поэтому HTTP-код 200 ещё не
 * значит, что пуш дошёл.
 */

export const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

export type ExpoPushMessage = {
  to: string;
  title: string;
  body: string;
  data: { route: string; topic: PushTopic; event: string };
  sound: "default";
  priority: "high";
  channelId: "admin-alerts";
};

export type ExpoPushTicket = {
  status: "ok" | "error";
  id?: string;
  message?: string;
  details?: { error?: string; [key: string]: unknown };
};

type FetchResponse = {
  ok: boolean;
  status: number;
  text?: () => Promise<string>;
  json?: () => Promise<unknown>;
};

export type PushFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<FetchResponse>;

let transport: PushFetch = (url, init) => {
  const fetchFn = (globalThis as { fetch?: PushFetch }).fetch;
  if (!fetchFn) return Promise.reject(new Error("fetch недоступен"));
  return fetchFn(url, init);
};

/** Подмена транспорта для тестов. */
export function setPushTransport(next: PushFetch | null) {
  transport = next ?? ((url, init) => {
    const fetchFn = (globalThis as { fetch?: PushFetch }).fetch;
    if (!fetchFn) return Promise.reject(new Error("fetch недоступен"));
    return fetchFn(url, init);
  });
}

function timeoutSignal() {
  const api = (AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal }).timeout;
  return api ? api(10_000) : undefined;
}

/** Одна пачка не больше 100 сообщений. */
export async function sendExpoPushBatch(messages: ExpoPushMessage[]): Promise<ExpoPushTicket[]> {
  if (!messages.length) return [];
  if (messages.length > 100) throw new Error("Expo Push: пачка больше 100 сообщений");
  const response = await transport(EXPO_PUSH_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(messages),
    signal: timeoutSignal(),
  });
  if (!response.ok) {
    let detail = "";
    try {
      detail = response.text ? await response.text() : "";
    } catch {
      // Тело ответа не обязательно читается.
    }
    throw new Error("Expo Push HTTP " + response.status + (detail ? ": " + detail.replace(/\s+/g, " ").slice(0, 200) : ""));
  }
  let body: unknown;
  try {
    body = response.json ? await response.json() : null;
  } catch {
    throw new Error("Expo Push вернул не JSON");
  }
  const data = (body && typeof body === "object" ? (body as { data?: unknown }).data : null);
  if (!Array.isArray(data)) throw new Error("Expo Push вернул ответ без тикетов");
  return data as ExpoPushTicket[];
}

export async function sendExpoPush(messages: ExpoPushMessage[]): Promise<ExpoPushTicket[]> {
  const tickets: ExpoPushTicket[] = [];
  for (let offset = 0; offset < messages.length; offset += 100) {
    tickets.push(...await sendExpoPushBatch(messages.slice(offset, offset + 100)));
  }
  return tickets;
}
