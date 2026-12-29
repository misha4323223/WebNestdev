import { listAdmins } from "../admin/admin-store.js";
import {
  deletePushSubscription,
  isExpoPushToken,
  listPushSubscriptions,
  markPushFailure,
  markPushSuccess,
  type PushSubscriptionRecord,
  type PushTopic,
} from "./push-store.js";
import { sendExpoPushBatch, type ExpoPushMessage, type ExpoPushTicket } from "./push-sender.js";

/**
 * Диспетчер push-уведомлений админки.
 *
 * Дебаунс — один и тот же ключ события не чаще раза в 10 минут на администратора. Ночью
 * (23:00–08:00 МСК) события тем `incidents` и `nodes` не уходят сразу, а копятся и отправляются
 * одним дайджестом после 08:00. Получатели — только активные админы и только те темы, на которые
 * подписано устройство.
 */

const DEBOUNCE_MS = 10 * 60 * 1000;
const NIGHT_START_HOUR = 23;
const NIGHT_END_HOUR = 8;
const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;
const DIGEST_MAX_BODY = 280;

const ROUTE_PATTERNS = [
  /^\/(?:clients|money|failures|nodes|quotas|support|hosting|showcase|abuse|onboarding|visitors)(?:\/[A-Za-z0-9_-]{1,64})?$/,
  /^\/user\/[A-Za-z0-9_-]{1,64}$/,
];

const FALLBACK_ROUTE: Record<PushTopic, string> = {
  signups: "/clients",
  payments: "/money",
  incidents: "/failures",
  nodes: "/nodes",
  support: "/support",
  hosting: "/hosting",
  showcase: "/showcase",
  abuse: "/abuse",
  visitors: "/visitors",
};

export type AdminPushInput = {
  topic: PushTopic;
  event: string;
  title: string;
  body: string;
  route: string;
  key?: string;
};

export type AdminPushResult = {
  sent: number;
  failed: number;
  queued?: boolean;
  debounced?: boolean;
  skipped?: boolean;
};

export type AdminPushDeps = {
  now?: () => Date;
  listSubscriptions?: () => Promise<PushSubscriptionRecord[]>;
  listAdmins?: () => Promise<Array<{ id: string }>>;
  sendBatch?: (messages: ExpoPushMessage[]) => Promise<ExpoPushTicket[]>;
  log?: (message: string) => void;
};

type DigestEntry = { input: Required<Pick<AdminPushInput, "key">> & AdminPushInput; at: number };

const lastSentByAdmin = new Map<string, Map<string, number>>();
let digestQueue: DigestEntry[] = [];
let schedulerTimer: NodeJS.Timeout | null = null;

export function isAllowedAdminRoute(route: string): boolean {
  return ROUTE_PATTERNS.some(pattern => pattern.test(route));
}

function safeRoute(route: string, topic: PushTopic): string {
  return isAllowedAdminRoute(route) ? route : FALLBACK_ROUTE[topic];
}

function mskHour(now: Date): number {
  return new Date(now.getTime() + MSK_OFFSET_MS).getUTCHours();
}

export function isMskNight(now: Date): boolean {
  const hour = mskHour(now);
  return hour >= NIGHT_START_HOUR || hour < NIGHT_END_HOUR;
}

function eventKey(input: AdminPushInput): string {
  return input.key ?? input.event + ":" + input.route + ":" + input.title + ":" + input.body;
}

function buildMessage(
  subscription: PushSubscriptionRecord,
  input: { title: string; body: string; route: string; topic: PushTopic; event: string },
): ExpoPushMessage {
  return {
    to: subscription.token,
    title: input.title,
    body: input.body,
    data: {
      route: safeRoute(input.route, input.topic),
      topic: input.topic,
      event: input.event,
    },
    sound: "default",
    priority: "high",
    channelId: "admin-alerts",
  };
}

async function deliver(
  messages: ExpoPushMessage[],
  deps: AdminPushDeps,
  log: (message: string) => void,
): Promise<{ sent: number; failed: number }> {
  const sendBatch = deps.sendBatch ?? sendExpoPushBatch;
  let sent = 0;
  let failed = 0;
  for (let offset = 0; offset < messages.length; offset += 100) {
    const chunk = messages.slice(offset, offset + 100);
    let tickets: ExpoPushTicket[];
    try {
      tickets = await sendBatch(chunk);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log("отправка не удалась: " + reason);
      for (const message of chunk) {
        failed += 1;
        await markPushFailure(message.to, reason).catch(() => undefined);
      }
      continue;
    }
    for (let index = 0; index < chunk.length; index++) {
      const message = chunk[index];
      const ticket = tickets[index];
      if (ticket?.status === "ok") {
        sent += 1;
        await markPushSuccess(message.to).catch(() => undefined);
        continue;
      }
      failed += 1;
      const detail = ticket?.details?.error ?? ticket?.message ?? "Expo не подтвердил доставку";
      if (ticket?.details?.error === "DeviceNotRegistered") {
        await deletePushSubscription(message.to).catch(() => undefined);
      } else {
        await markPushFailure(message.to, String(detail)).catch(() => undefined);
      }
    }
  }
  return { sent, failed };
}

async function activeSubscriptions(deps: AdminPushDeps): Promise<PushSubscriptionRecord[]> {
  const [subscriptions, admins] = await Promise.all([
    (deps.listSubscriptions ?? listPushSubscriptions)(),
    (deps.listAdmins ?? listAdmins)(),
  ]);
  const active = new Set(admins.map(admin => admin.id));
  return subscriptions.filter(subscription =>
    !subscription.disabled &&
    isExpoPushToken(subscription.token) &&
    active.has(subscription.adminId) &&
    subscription.topics.length > 0,
  );
}

/** Отправляет событие подписчикам с учётом темы, активности админа, дебаунса и ночного окна. */
export async function notifyAdminPush(input: AdminPushInput, deps: AdminPushDeps = {}): Promise<AdminPushResult> {
  const now = deps.now?.() ?? new Date();
  const nowMs = now.getTime();
  const key = eventKey(input);
  const log = deps.log ?? (message => console.warn("[push] " + message));

  if ((input.topic === "incidents" || input.topic === "nodes") && isMskNight(now)) {
    if (!digestQueue.some(entry => entry.input.key === key)) {
      digestQueue.push({ input: { ...input, key }, at: nowMs });
      // Ночью очередь ограничивается разумным размером: один дайджест не должен разрастаться до
      // сотен строк из-за одного зависшего цикла.
      if (digestQueue.length > 200) digestQueue = digestQueue.slice(-200);
    }
    return { sent: 0, failed: 0, queued: true };
  }

  const subscriptions = (await activeSubscriptions(deps)).filter(subscription => subscription.topics.includes(input.topic));
  if (!subscriptions.length) return { sent: 0, failed: 0, skipped: true };

  const byAdmin = new Map<string, PushSubscriptionRecord[]>();
  for (const subscription of subscriptions) {
    const list = byAdmin.get(subscription.adminId) ?? [];
    list.push(subscription);
    byAdmin.set(subscription.adminId, list);
  }

  const messages: ExpoPushMessage[] = [];
  let debounced = false;
  for (const [adminId, adminSubscriptions] of byAdmin) {
    const seen = lastSentByAdmin.get(adminId) ?? new Map<string, number>();
    const previous = seen.get(key);
    if (previous !== undefined && nowMs - previous < DEBOUNCE_MS) {
      debounced = true;
      continue;
    }
    seen.set(key, nowMs);
    lastSentByAdmin.set(adminId, seen);
    for (const subscription of adminSubscriptions) {
      messages.push(buildMessage(subscription, input));
    }
  }
  if (!messages.length) return { sent: 0, failed: 0, ...(debounced ? { debounced: true } : { skipped: true }) };

  const result = await deliver(messages, deps, log);
  return { ...result, ...(debounced ? { debounced: true } : {}) };
}

function digestBody(entries: Array<{ input: AdminPushInput }>): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const entry of entries) {
    const line = entry.input.title + ": " + entry.input.body;
    if (seen.has(line)) continue;
    seen.add(line);
    parts.push(line);
  }
  const text = parts.join(" · ");
  return text.length > DIGEST_MAX_BODY ? text.slice(0, DIGEST_MAX_BODY - 1).trimEnd() + "…" : text;
}

/**
 * Отправляет накопленный за ночь дайджест, когда ночное окно закончилось. Возвращает число
 * отправленных сообщений; вне окна и при пустой очереди ничего не делает.
 */
export async function flushPushDigest(deps: AdminPushDeps = {}): Promise<{ sent: number; failed: number; pending: number }> {
  const now = deps.now?.() ?? new Date();
  if (isMskNight(now)) return { sent: 0, failed: 0, pending: digestQueue.length };
  if (!digestQueue.length) return { sent: 0, failed: 0, pending: 0 };
  const entries = digestQueue;
  digestQueue = [];
  const log = deps.log ?? (message => console.warn("[push] " + message));
  const subscriptions = (await activeSubscriptions(deps)).filter(subscription =>
    subscription.topics.includes("incidents") || subscription.topics.includes("nodes"),
  );
  if (!subscriptions.length) return { sent: 0, failed: 0, pending: 0 };

  const messages: ExpoPushMessage[] = [];
  for (const subscription of subscriptions) {
    const relevant = entries.filter(entry => subscription.topics.includes(entry.input.topic));
    if (!relevant.length) continue;
    const first = relevant[0].input;
    const topics = new Set(relevant.map(entry => entry.input.topic));
    const topic: PushTopic = topics.has("incidents") ? "incidents" : "nodes";
    messages.push(buildMessage(subscription, {
      title: "Сводка за ночь",
      body: digestBody(relevant),
      route: safeRoute(first.route, topic),
      topic,
      event: "digest",
    }));
  }
  if (!messages.length) return { sent: 0, failed: 0, pending: 0 };
  const result = await deliver(messages, deps, log);
  return { ...result, pending: 0 };
}

/** Сброс состояния между тестами. */
export function resetPushState() {
  lastSentByAdmin.clear();
  digestQueue = [];
}

/** Раз в минуту проверяет, не пора ли отправить ночной дайджест. */
export function startAdminPushScheduler(intervalMs = 60_000): () => void {
  if (schedulerTimer) clearInterval(schedulerTimer);
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    void flushPushDigest().catch(error => {
      console.warn("[push] дайджест не отправлен: " + (error instanceof Error ? error.message : String(error)));
    });
  };
  schedulerTimer = setInterval(tick, Math.max(10_000, intervalMs));
  schedulerTimer.unref?.();
  return () => {
    stopped = true;
    if (schedulerTimer) clearInterval(schedulerTimer);
    schedulerTimer = null;
  };
}

export function stopAdminPushScheduler() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = null;
}
