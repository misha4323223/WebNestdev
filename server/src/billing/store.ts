import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { discardTempFile } from "../storage/temp-file.js";
import path from "node:path";
import { getTable, isPostgresEnabled, ydbQuery } from "../storage/ydb.js";
import { FREE_PLAN, type PlanId } from "../account/plans.js";
import { isOrganizationSubject, organizationPlanLevel } from "../organizations/subject.js";
import { planDisplayName } from "./plan-settings.js";

/**
 * Платежи и подписки — то, что делает оплату настоящей.
 *
 * Платёж живёт двумя состояниями: `pending` (счёт выставлен, ждём уведомление Робокассы) и `paid`
 * (уведомление пришло с верной подписью). Подписка — отдельная запись: она переживает платежи и
 * отвечает на единственный вопрос, который важен остальному серверу — какой тариф у аккаунта
 * сейчас. Хранилище то же, что у остальных данных: PostgreSQL в бою, JSON-файлы локально.
 */

export type PaymentStatus = "pending" | "paid" | "failed";

export type BillingPayment = {
  invId: number;
  userId: string;
  plan: PlanId;
  /** Сумма в рублях. */
  amount: number;
  /** Срок оплаченного периода: 1 месяц или 12 месяцев (годовая подписка). */
  months: number;
  status: PaymentStatus;
  kind: "initial" | "renewal";
  /** Первый платёж серии — по нему Робокасса списывает следующие. */
  parentInvId: number | null;
  createdAt: string;
  paidAt: string | null;
  /** Сколько раз пытались списать автопродление: после третьей неудачи подписка не продлевается. */
  attempts: number;
  /**
   * Отдельное согласие на автопродление, данное при оформлении счёта. Магазин лишь разрешает
   * продление; сама подписка продлевается только по этой отметке (см. 376-ФЗ о подписках).
   */
  autoRenew: boolean;
  /** Цена тарифа до скидки по промокоду; null — платёж без промокода. */
  baseAmount: number | null;
  /** Промокод, который дал скидку на этот счёт. */
  promoCodeId: string | null;
  /** Процент промокода: по нему видно, почему сумма ниже витрины. */
  promoDiscount: number | null;
};

export type SubscriptionRecord = {
  userId: string;
  plan: PlanId;
  /** `canceled` — подписка действует до `renewsAt`, но автопродление выключено. */
  status: "active" | "canceled" | "expired";
  startedAt: string;
  renewsAt: string;
  /** Сколько месяцев длится один период: 1 месяц или 12 месяцев. */
  months: number;
  autoRenew: boolean;
  parentInvId: number;
  /**
   * Когда ушло письмо-предупреждение о списании для текущего периода. Без него свипер не
   * списывает деньги (376-ФЗ требует сообщать о платежах заранее), поэтому `null` здесь — не
   * «забыли», а «списывать пока нельзя».
   */
  noticeAt: string | null;
  /** Неудачные попытки автопродления подряд: после третьей подписка истекает. */
  renewalAttempts: number;
  updatedAt: string;
};

const root = process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev");
const locks = new Map<string, Promise<unknown>>();

async function withLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const current = previous.then(() => gate);
  locks.set(key, current);
  await previous;
  try { return await action(); }
  finally { release(); if (locks.get(key) === current) locks.delete(key); }
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(file, "utf8")) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

async function writeJsonAtomic(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try { await writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 }); await rename(temp, file); }
  catch (error) { await discardTempFile(temp); throw error; }
}

const paymentsFile = () => path.join(root, "billing", "payments.json");
const subscriptionsFile = () => path.join(root, "billing", "subscriptions.json");
const countersFile = () => path.join(root, "billing", "counters.json");

/** Номер счёта Робокассы — целое число. Счётчик общий, чтобы номера не повторялись между аккаунтами. */
async function nextInvId(): Promise<number> {
  const start = 100_000;
  if (isPostgresEnabled()) {
    const table = ydbQuery().identifier(getTable("billing_counters"));
    const [rows] = await ydbQuery()<Array<{ value: number | string | bigint }>>`
      INSERT INTO ${table} (id, value) VALUES ('invoice', ${start})
      ON CONFLICT (id) DO UPDATE SET value = ${table}.value + 1
      RETURNING value
    `;
    return Number(rows[0]?.value ?? start);
  }
  return withLock("billing", async () => {
    const counters = await readJson<Record<string, number>>(countersFile(), {});
    const current = Number(counters.invoice ?? start - 1);
    const value = Math.max(start, Number.isFinite(current) ? current + 1 : start);
    counters.invoice = value;
    await writeJsonAtomic(countersFile(), counters);
    return value;
  });
}

/**
 * Номер для любого счёта Робокассы. Донат — не подписка, но живёт в том же магазине и в том же
 * диапазоне номеров, поэтому берёт номер из общего счётчика: два счётчика рано или поздно выдали
 * бы один и тот же InvId, и уведомление об оплате попало бы не в тот платёж.
 */
export const allocateInvoiceId = nextInvId;

export async function createPayment(input: {
  userId: string;
  plan: PlanId;
  amount: number;
  kind?: "initial" | "renewal";
  parentInvId?: number | null;
  /** Согласие на автопродление: приходит от человека при оформлении счёта, по умолчанию его нет. */
  autoRenew?: boolean;
  /** Цена до скидки и само применение кода: нужны отчёту и разбору спорных сумм. */
  baseAmount?: number | null;
  promoCodeId?: string | null;
  promoDiscount?: number | null;
  /** Срок периода: 1 месяц или 12 месяцев; по нему продлевается подписка. */
  months?: number;
}): Promise<BillingPayment> {
  const payment: BillingPayment = {
    invId: await nextInvId(),
    userId: input.userId,
    plan: input.plan,
    amount: input.amount,
    months: input.months === 12 ? 12 : 1,
    status: "pending",
    kind: input.kind ?? "initial",
    parentInvId: input.parentInvId ?? null,
    createdAt: new Date().toISOString(),
    paidAt: null,
    attempts: 0,
    autoRenew: input.autoRenew === true,
    baseAmount: input.baseAmount ?? null,
    promoCodeId: input.promoCodeId ?? null,
    promoDiscount: input.promoDiscount ?? null,
  };
  if (isPostgresEnabled()) {
    await ydbQuery()`
      INSERT INTO ${ydbQuery().identifier(getTable("billing_payments"))}
        (inv_id, user_id, plan, amount, months, status, kind, parent_inv_id, created_at, paid_at, attempts, auto_renew, base_amount, promo_code_id, promo_discount)
      VALUES (${payment.invId}, ${payment.userId}, ${payment.plan}, ${payment.amount}, ${payment.months}, ${payment.status}, ${payment.kind}, ${payment.parentInvId}, ${payment.createdAt}, ${payment.paidAt}, ${payment.attempts}, ${payment.autoRenew}, ${payment.baseAmount}, ${payment.promoCodeId}, ${payment.promoDiscount})
    `;
    return payment;
  }
  await withLock("billing", async () => {
    const payments = await readJson<BillingPayment[]>(paymentsFile(), []);
    payments.push(payment);
    await writeJsonAtomic(paymentsFile(), payments);
  });
  return payment;
}

type PaymentRow = {
  inv_id: number | string | bigint;
  user_id: string;
  plan: string;
  amount: number | string | bigint;
  months: number | string | bigint | null;
  status: string;
  kind: string;
  parent_inv_id: number | string | bigint | null;
  created_at: string;
  paid_at: string | null;
  attempts: number | string | bigint | null;
  auto_renew: boolean | null;
  base_amount: number | string | bigint | null;
  promo_code_id: string | null;
  promo_discount: number | string | bigint | null;
};

function paymentFromRow(row: PaymentRow): BillingPayment {
  return {
    invId: Number(row.inv_id),
    userId: row.user_id,
    plan: row.plan as PlanId,
    amount: Number(row.amount),
    months: Number(row.months ?? 1) === 12 ? 12 : 1,
    status: row.status as PaymentStatus,
    kind: row.kind === "renewal" ? "renewal" : "initial",
    parentInvId: row.parent_inv_id == null ? null : Number(row.parent_inv_id),
    createdAt: row.created_at,
    paidAt: row.paid_at || null,
    attempts: Number(row.attempts ?? 0),
    autoRenew: Boolean(row.auto_renew),
    baseAmount: row.base_amount == null ? null : Number(row.base_amount),
    promoCodeId: row.promo_code_id || null,
    promoDiscount: row.promo_discount == null ? null : Number(row.promo_discount),
  };
}

export async function getPayment(invId: number): Promise<BillingPayment | null> {
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<PaymentRow[]>`
      SELECT inv_id, user_id, plan, amount, months, status, kind, parent_inv_id, created_at, paid_at, attempts, auto_renew, base_amount, promo_code_id, promo_discount
      FROM ${ydbQuery().identifier(getTable("billing_payments"))}
      WHERE inv_id = ${invId}
      LIMIT 1
    `;
    return rows[0] ? paymentFromRow(rows[0]) : null;
  }
  const payments = await readJson<BillingPayment[]>(paymentsFile(), []);
  return payments.find(payment => payment.invId === invId) ?? null;
}

export async function listPayments(userId: string, limit = 20): Promise<BillingPayment[]> {
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<PaymentRow[]>`
      SELECT inv_id, user_id, plan, amount, months, status, kind, parent_inv_id, created_at, paid_at, attempts, auto_renew, base_amount, promo_code_id, promo_discount
      FROM ${ydbQuery().identifier(getTable("billing_payments"))}
      WHERE user_id = ${userId}
      ORDER BY created_at DESC
      LIMIT ${limit}
    `;
    return rows.map(paymentFromRow);
  }
  const payments = await readJson<BillingPayment[]>(paymentsFile(), []);
  return payments
    .filter(payment => payment.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

/**
 * Все платежи за окно — для админского реестра. В отличие от `listPayments` (история одного
 * аккаунта) здесь нужен срез по всей платформе: сколько денег пришло, что зависло в `pending` и
 * у кого автопродление падало.
 */
export async function listAllPayments(options: { sinceIso: string; limit?: number }): Promise<BillingPayment[]> {
  const limit = Math.max(1, Math.min(1000, Math.trunc(options.limit ?? 200)));
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<PaymentRow[]>`
      SELECT inv_id, user_id, plan, amount, months, status, kind, parent_inv_id, created_at, paid_at, attempts, auto_renew, base_amount, promo_code_id, promo_discount
      FROM ${ydbQuery().identifier(getTable("billing_payments"))}
      WHERE created_at >= ${options.sinceIso}
      ORDER BY created_at DESC
      LIMIT ${limit}
    `;
    return rows.map(paymentFromRow);
  }
  const payments = await readJson<BillingPayment[]>(paymentsFile(), []);
  return payments
    .filter(payment => payment.createdAt >= options.sinceIso)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

/** Есть ли по аккаунту счёт этого вида, созданный после указанного времени (ждём уведомление). */
export async function hasPendingPayment(userId: string, kind: "initial" | "renewal", sinceIso: string): Promise<boolean> {
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<Array<{ inv_id: number | string | bigint }>>`
      SELECT inv_id FROM ${ydbQuery().identifier(getTable("billing_payments"))}
      WHERE user_id = ${userId} AND kind = ${kind} AND status = 'pending' AND created_at > ${sinceIso}
      LIMIT 1
    `;
    return rows.length > 0;
  }
  const payments = await readJson<BillingPayment[]>(paymentsFile(), []);
  return payments.some(payment => payment.userId === userId && payment.kind === kind && payment.status === "pending" && payment.createdAt > sinceIso);
}

type SubscriptionRow = {
  user_id: string;
  plan: string;
  status: string;
  started_at: string;
  renews_at: string;
  months: number | string | bigint | null;
  auto_renew: boolean;
  parent_inv_id: number | string | bigint;
  notice_at: string | null;
  renewal_attempts: number | string | bigint | null;
  updated_at: string;
};

function subscriptionFromRow(row: SubscriptionRow): SubscriptionRecord {
  return {
    userId: row.user_id,
    plan: row.plan as PlanId,
    status: row.status as SubscriptionRecord["status"],
    startedAt: row.started_at,
    renewsAt: row.renews_at,
    months: Number(row.months ?? 1) === 12 ? 12 : 1,
    autoRenew: Boolean(row.auto_renew),
    parentInvId: Number(row.parent_inv_id),
    noticeAt: row.notice_at || null,
    renewalAttempts: Number(row.renewal_attempts ?? 0),
    updatedAt: row.updated_at,
  };
}

export async function getSubscriptionRecord(userId: string): Promise<SubscriptionRecord | null> {
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<SubscriptionRow[]>`
      SELECT user_id, plan, status, started_at, renews_at, months, auto_renew, parent_inv_id, notice_at, renewal_attempts, updated_at
      FROM ${ydbQuery().identifier(getTable("billing_subscriptions"))}
      WHERE user_id = ${userId}
      LIMIT 1
    `;
    return rows[0] ? subscriptionFromRow(rows[0]) : null;
  }
  const subscriptions = await readJson<Record<string, SubscriptionRecord>>(subscriptionsFile(), {});
  return subscriptions[userId] ?? null;
}

async function saveSubscription(record: SubscriptionRecord) {
  if (isPostgresEnabled()) {
    await ydbQuery()`
      UPSERT INTO ${ydbQuery().identifier(getTable("billing_subscriptions"))}
        (user_id, plan, status, started_at, renews_at, months, auto_renew, parent_inv_id, notice_at, renewal_attempts, updated_at)
      VALUES (${record.userId}, ${record.plan}, ${record.status}, ${record.startedAt}, ${record.renewsAt}, ${record.months}, ${record.autoRenew}, ${record.parentInvId}, ${record.noticeAt}, ${record.renewalAttempts}, ${record.updatedAt})
    `;
    return record;
  }
  await withLock("billing", async () => {
    const subscriptions = await readJson<Record<string, SubscriptionRecord>>(subscriptionsFile(), {});
    subscriptions[record.userId] = record;
    await writeJsonAtomic(subscriptionsFile(), subscriptions);
  });
  return record;
}

/** Прибавляет календарный месяц: подписка на месяц не должна «съезжать» на 30 дней. */
export function addMonth(value: Date) {
  return addMonths(value, 1);
}

/** Несколько календарных месяцев сразу — для выдачи тарифа на 3 или 12 месяцев. */
function addMonths(value: Date, count: number) {
  const next = new Date(value);
  next.setUTCMonth(next.getUTCMonth() + count);
  return next;
}

export function isSubscriptionLive(record: SubscriptionRecord | null, now = new Date()) {
  return Boolean(record && record.plan !== FREE_PLAN && new Date(record.renewsAt).getTime() > now.getTime());
}

/**
 * Тариф аккаунта — единственное место, где он берётся. Просроченная подписка сразу означает
 * бесплатный тариф: отдельная задача «понизить всех ночью» не нужна, а лимиты не могут остаться
 * платными после окончания оплаченного срока.
 */
export async function planForUser(userId: string, now = new Date()): Promise<PlanId> {
  // Компания — отдельный биллинговый субъект: её уровень задаёт тариф компании, а не подписка сотрудника.
  if (isOrganizationSubject(userId)) {
    return (await organizationPlanLevel(userId)) ?? FREE_PLAN;
  }
  const record = await getSubscriptionRecord(userId);
  return isSubscriptionLive(record, now) ? record!.plan : FREE_PLAN;
}

export const accountPlanFor = planForUser;

/**
 * Подписка после успешного платежа. Функция чистая: одинаковая для JSON и PostgreSQL, поэтому
 * правило продления нельзя случайно разойтись между хранилищами.
 */
function subscriptionAfterPayment(
  payment: BillingPayment,
  existing: SubscriptionRecord | null,
  now: Date,
): SubscriptionRecord {
  const live = isSubscriptionLive(existing, now);
  const base = live && existing!.plan === payment.plan ? new Date(existing!.renewsAt) : now;
  const months = payment.months === 12 ? 12 : 1;
  return {
    userId: payment.userId,
    plan: payment.plan,
    status: "active",
    startedAt: live ? existing!.startedAt : now.toISOString(),
    renewsAt: addMonths(base, months).toISOString(),
    months,
    // Выбор человека важнее настройки сервера: подписку, у которой автопродление выключили, платёж
    // не включает обратно, а новая подписка продлевается только по согласию из счёта. Проверка
    // строгая: у счетов, созданных до появления отметки, поля в хранилище просто нет.
    autoRenew: live ? existing!.autoRenew : payment.autoRenew === true,
    parentInvId: payment.kind === "renewal" && existing ? existing.parentInvId : payment.invId,
    // Новый оплаченный период — новое предупреждение: старый noticeAt из прошлого периода
    // ничего не говорит о списании за следующий месяц.
    noticeAt: null,
    renewalAttempts: 0,
    updatedAt: now.toISOString(),
  };
}

type PaymentPaidResult =
  | { payment: BillingPayment; alreadyPaid: true }
  | { payment: BillingPayment; alreadyPaid: false; subscription: SubscriptionRecord };

/**
 * Уведомление об оплате подтверждено: платёж закрывается один раз (Робокасса повторяет
 * уведомление, пока не получит `OK{InvId}`), а подписка продлевается от текущего срока, поэтому
 * ранняя оплата не теряет уже оплаченные дни.
 *
 * Закрытие платежа и продление подписки — один шаг: `UPDATE … WHERE status <> 'paid'`
 * возвращает строку только одному из одновременных уведомлений, а в PostgreSQL оба изменения
 * входят в одну транзакцию. Раньше два запроса читали `pending` до записи, и подписка могла
 * получить два месяца за одну оплату. Неудачная попытка не закрывает платёж навсегда: успешное
 * уведомление после неё всё ещё может его активировать.
 *
 * Автопродление у новой подписки включается только по согласию, которое человек дал при
 * оформлении счёта: настройка магазина разрешает продление, а не включает его.
 */
export async function markPaymentPaid(invId: number, now = new Date()): Promise<PaymentPaidResult | null> {
  const paidAt = now.toISOString();
  if (isPostgresEnabled()) {
    let outcome: PaymentPaidResult | null = null;
    await ydbQuery().transaction({}, async tx => {
      const [claimed] = await tx<PaymentRow[]>`
        UPDATE ${tx.identifier(getTable("billing_payments"))}
        SET status = 'paid', paid_at = ${paidAt}
        WHERE inv_id = ${invId} AND status <> 'paid'
        RETURNING inv_id, user_id, plan, amount, months, status, kind, parent_inv_id, created_at, paid_at, attempts, auto_renew, base_amount, promo_code_id, promo_discount
      `;
      if (!claimed[0]) {
        const [existing] = await tx<PaymentRow[]>`
          SELECT inv_id, user_id, plan, amount, months, status, kind, parent_inv_id, created_at, paid_at, attempts, auto_renew, base_amount, promo_code_id, promo_discount
          FROM ${tx.identifier(getTable("billing_payments"))}
          WHERE inv_id = ${invId}
          LIMIT 1
        `;
        // Платёж уже закрыт (или не ждёт оплаты): повторное уведомление ничего не продлевает.
        outcome = existing[0] ? { payment: paymentFromRow(existing[0]), alreadyPaid: true } : null;
        return;
      }
      const payment = paymentFromRow(claimed[0]);
      // Разные счета одного человека могут подтвердиться одновременно. Блокировка по user_id
      // сериализует чтение и запись подписки, поэтому второй платёж увидит уже продлённый срок,
      // а не перезапишет его устаревшим значением.
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${payment.userId}, 0))`;
      const [subscriptions] = await tx<SubscriptionRow[]>`
        SELECT user_id, plan, status, started_at, renews_at, months, auto_renew, parent_inv_id, notice_at, renewal_attempts, updated_at
        FROM ${tx.identifier(getTable("billing_subscriptions"))}
        WHERE user_id = ${payment.userId}
        LIMIT 1
      `;
      const record = subscriptionAfterPayment(
        payment,
        subscriptions[0] ? subscriptionFromRow(subscriptions[0]) : null,
        now,
      );
      await tx`
        UPSERT INTO ${tx.identifier(getTable("billing_subscriptions"))}
          (user_id, plan, status, started_at, renews_at, months, auto_renew, parent_inv_id, notice_at, renewal_attempts, updated_at)
        VALUES (${record.userId}, ${record.plan}, ${record.status}, ${record.startedAt}, ${record.renewsAt}, ${record.months}, ${record.autoRenew}, ${record.parentInvId}, ${record.noticeAt}, ${record.renewalAttempts}, ${record.updatedAt})
      `;
      outcome = { payment, alreadyPaid: false, subscription: record };
    });
    return outcome;
  }

  return withLock("billing", async () => {
    const payments = await readJson<BillingPayment[]>(paymentsFile(), []);
    const stored = payments.find(item => item.invId === invId);
    if (!stored) return null;
    if (stored.status === "paid") return { payment: stored, alreadyPaid: true as const };

    stored.status = "paid";
    stored.paidAt = paidAt;
    await writeJsonAtomic(paymentsFile(), payments);

    try {
      const subscriptions = await readJson<Record<string, SubscriptionRecord>>(subscriptionsFile(), {});
      const existing = subscriptions[stored.userId] ?? null;
      const record = subscriptionAfterPayment(stored, existing, now);
      subscriptions[stored.userId] = record;
      await writeJsonAtomic(subscriptionsFile(), subscriptions);
      return { payment: stored, alreadyPaid: false as const, subscription: record };
    } catch (error) {
      // Два файла нельзя записать одной атомарной операцией. Если подписка не сохранилась,
      // возвращаем платёж в pending: повторное уведомление попробует снова, а не потеряет месяц.
      stored.status = "pending";
      stored.paidAt = null;
      await writeJsonAtomic(paymentsFile(), payments).catch(() => undefined);
      throw error;
    }
  });
}

export async function markPaymentFailed(invId: number) {
  if (isPostgresEnabled()) {
    await ydbQuery()`
      UPDATE ${ydbQuery().identifier(getTable("billing_payments"))}
      SET status = 'failed', attempts = attempts + 1
      WHERE inv_id = ${invId} AND status <> 'paid'
    `;
    return;
  }
  await withLock("billing", async () => {
    const payments = await readJson<BillingPayment[]>(paymentsFile(), []);
    const stored = payments.find(item => item.invId === invId);
    if (stored && stored.status !== "paid") { stored.status = "failed"; stored.attempts += 1; }
    await writeJsonAtomic(paymentsFile(), payments);
  });
}

/** Включает или выключает автопродление. Возвращает null, если платной подписки нет. */
export async function setAutoRenew(userId: string, autoRenew: boolean, now = new Date()) {
  const record = await getSubscriptionRecord(userId);
  const live = isSubscriptionLive(record, now);
  if (!record || !live) return null;
  return saveSubscription({
    ...record,
    autoRenew,
    status: autoRenew ? "active" : "canceled",
    updatedAt: now.toISOString(),
  });
}

/**
 * Тариф без оплаты — действие администратора.
 *
 * Срок всегда считается от текущего `planUntil`, если подписка ещё действует, и от сегодня,
 * если её нет. Это правило одно и для продления того же тарифа, и для перехода на другой:
 * выдача не должна отнимать уже оплаченные или ранее выданные дни. `days` — для коротких
 * компенсаций («плюс один день»), `months` — для обычной выдачи.
 *
 * Автопродление выключено, иначе свипер выставил бы счёт живому человеку, а `noticeAt` пуст —
 * письмо о списании за выданный период не отправляется. Понижение до бесплатного — это истечение
 * срока: `planForUser` читает его как free, и оплаченные дни не остаются.
 */
export async function grantSubscription(input: {
  userId: string;
  plan: PlanId;
  months?: number;
  /** Короткий срок в днях; при наличии важнее `months`. */
  days?: number;
  now?: Date;
}): Promise<SubscriptionRecord | null> {
  const now = input.now ?? new Date();
  const months = Math.max(1, Math.min(12, Math.trunc(input.months ?? 1)));
  const days = input.days === undefined ? null : Math.max(1, Math.min(366, Math.trunc(input.days)));
  const existing = await getSubscriptionRecord(input.userId);

  if (input.plan === FREE_PLAN) {
    // Снимать нечего — аккаунт и так без подписки; null говорит «изменений нет».
    if (!existing || !isSubscriptionLive(existing, now)) return null;
    return saveSubscription({
      ...existing,
      plan: FREE_PLAN,
      status: "expired",
      renewsAt: now.toISOString(),
      autoRenew: false,
      updatedAt: now.toISOString(),
    });
  }

  const live = Boolean(existing && isSubscriptionLive(existing, now));
  const base = live ? new Date(existing!.renewsAt) : now;
  const renewsAt = days !== null
    ? new Date(base.getTime() + days * 86_400_000).toISOString()
    : addMonths(base, months).toISOString();
  return saveSubscription({
    userId: input.userId,
    plan: input.plan,
    status: "active",
    startedAt: live ? existing!.startedAt : now.toISOString(),
    renewsAt,
    months: days !== null ? 1 : months,
    autoRenew: false,
    parentInvId: live ? existing!.parentInvId : 0,
    noticeAt: null,
    renewalAttempts: 0,
    updatedAt: now.toISOString(),
  });
}

/**
 * Все подписки платформы — для реестра в админке и калибровки пула. Срок хранения не нужен:
 * записей ровно столько, сколько платных аккаунтов, плюс истёкшие.
 */
export async function listSubscriptions(limit = 5000): Promise<SubscriptionRecord[]> {
  const take = Math.max(1, Math.min(20_000, Math.trunc(limit)));
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<SubscriptionRow[]>`
      SELECT user_id, plan, status, started_at, renews_at, months, auto_renew, parent_inv_id, notice_at, renewal_attempts, updated_at
      FROM ${ydbQuery().identifier(getTable("billing_subscriptions"))}
      ORDER BY renews_at DESC
      LIMIT ${take}
    `;
    return rows.map(subscriptionFromRow);
  }
  const subscriptions = await readJson<Record<string, SubscriptionRecord>>(subscriptionsFile(), {});
  return Object.values(subscriptions)
    .sort((a, b) => b.renewsAt.localeCompare(a.renewsAt))
    .slice(0, take);
}

/** Подписки, которые истекают в ближайшие `withinMs` миллисекунд (для push-напоминания). */
export async function listSubscriptionsExpiring(now = new Date(), withinMs = 86_400_000): Promise<SubscriptionRecord[]> {
  const iso = now.toISOString();
  const limit = new Date(now.getTime() + withinMs).toISOString();
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<SubscriptionRow[]>`
      SELECT user_id, plan, status, started_at, renews_at, months, auto_renew, parent_inv_id, notice_at, renewal_attempts, updated_at
      FROM ${ydbQuery().identifier(getTable("billing_subscriptions"))}
      WHERE plan <> ${FREE_PLAN} AND status <> 'expired' AND renews_at > ${iso} AND renews_at <= ${limit}
      ORDER BY renews_at
    `;
    return rows.map(subscriptionFromRow).filter(record => record.plan !== FREE_PLAN);
  }
  const subscriptions = await readJson<Record<string, SubscriptionRecord>>(subscriptionsFile(), {});
  return Object.values(subscriptions)
    .filter(record => record.plan !== FREE_PLAN && record.status !== "expired" && record.renewsAt > iso && record.renewsAt <= limit)
    .sort((a, b) => a.renewsAt.localeCompare(b.renewsAt));
}

/**
 * Подписки, которые пора продлить: срок вышел, автопродление включено — и человек предупреждён
 * письмом (`notice_at`). Условие про предупреждение не украшение: без него платформа списывала
 * бы деньги молча, а этого не разрешает 376-ФЗ.
 */
export async function listDueSubscriptions(now = new Date()): Promise<SubscriptionRecord[]> {
  const iso = now.toISOString();
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<SubscriptionRow[]>`
      SELECT user_id, plan, status, started_at, renews_at, months, auto_renew, parent_inv_id, notice_at, renewal_attempts, updated_at
      FROM ${ydbQuery().identifier(getTable("billing_subscriptions"))}
      WHERE auto_renew = true AND notice_at IS NOT NULL AND renews_at <= ${iso}
      ORDER BY renews_at
    `;
    return rows.map(subscriptionFromRow).filter(record => record.plan !== FREE_PLAN);
  }
  const subscriptions = await readJson<Record<string, SubscriptionRecord>>(subscriptionsFile(), {});
  return Object.values(subscriptions)
    .filter(record => record.autoRenew && record.plan !== FREE_PLAN && Boolean(record.noticeAt) && record.renewsAt <= iso)
    .sort((a, b) => a.renewsAt.localeCompare(b.renewsAt));
}

/**
 * Подписки, которым скоро продление и о котором ещё не предупреждали: с них начинается цикл
 * писем. Срок впереди (`renewsAt > now`), поэтому предупреждение всегда приходит до списания.
 */
export async function listSubscriptionsForNotice(now: Date, withinDays: number): Promise<SubscriptionRecord[]> {
  const iso = now.toISOString();
  const limit = new Date(now.getTime() + withinDays * 86_400_000).toISOString();
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<SubscriptionRow[]>`
      SELECT user_id, plan, status, started_at, renews_at, months, auto_renew, parent_inv_id, notice_at, renewal_attempts, updated_at
      FROM ${ydbQuery().identifier(getTable("billing_subscriptions"))}
      WHERE auto_renew = true AND notice_at IS NULL AND renews_at > ${iso} AND renews_at <= ${limit}
      ORDER BY renews_at
    `;
    return rows.map(subscriptionFromRow).filter(record => record.plan !== FREE_PLAN);
  }
  const subscriptions = await readJson<Record<string, SubscriptionRecord>>(subscriptionsFile(), {});
  return Object.values(subscriptions)
    .filter(record => record.autoRenew && record.plan !== FREE_PLAN && !record.noticeAt && record.renewsAt > iso && record.renewsAt <= limit)
    .sort((a, b) => a.renewsAt.localeCompare(b.renewsAt));
}

/** Отмечает, что письмо-предупреждение о списании ушло: только после этого подписка может списаться. */
export async function markNoticeSent(userId: string, now = new Date()) {
  const record = await getSubscriptionRecord(userId);
  if (!record) return null;
  return saveSubscription({ ...record, noticeAt: now.toISOString(), updatedAt: now.toISOString() });
}

/**
 * Неудачное автопродление: следующая попытка через сутки, но не больше трёх. После третьей
 * подписка остаётся истекать — платформа не списывает деньги бесконечно и не обещает доступ,
 * который не оплачен.
 */
export async function postponeRenewal(record: SubscriptionRecord, now = new Date()) {
  const attempts = record.renewalAttempts + 1;
  if (attempts >= 3) {
    return saveSubscription({ ...record, status: "expired", renewsAt: now.toISOString(), renewalAttempts: attempts, updatedAt: now.toISOString() });
  }
  return saveSubscription({ ...record, renewsAt: new Date(now.getTime() + 86_400_000).toISOString(), renewalAttempts: attempts, updatedAt: now.toISOString() });
}

/** Название тарифа для письма, чека и истории платежей — с учётом настройки витрины. */
export function planLabel(plan: PlanId) {
  return planDisplayName(plan);
}
