import type { PlanId } from "../account/plans.js";

/**
 * Промокоды: чистые правила без хранилища, сети и переменных окружения.
 *
 * Здесь только то, что можно проверить без базы: как выглядит код, действует ли он сейчас,
 * на какие тарифы распространяется, сколько раз его можно применить и какую сумму он даёт.
 * Это позволяет держать одну и ту же математику в предпросмотре, счёте, админке и тестах.
 *
 * Скидка промокода не складывается со скидкой тарифа: применяется большая из двух. Иначе
 * «−20% на тариф» и промокод «−15%» давали бы −32%, и цена на витрине разошлась бы с чеком.
 */

export const PROMO_PLANS = ["pro", "team"] as const;
export type PromoPlanId = (typeof PROMO_PLANS)[number];

export const PROMO_CODE_MIN_LENGTH = 3;
export const PROMO_CODE_MAX_LENGTH = 64;
export const PROMO_MIN_DISCOUNT_PERCENT = 1;
export const PROMO_MAX_DISCOUNT_PERCENT = 90;

/**
 * Сколько счёт держит применение кода. Ровно столько же живёт резерв в `promo_redemptions`:
 * неоплаченный счёт не должен занимать последнее использование навсегда, но и мгновенно
 * освобождать его нельзя — человек ещё может оплатить открытую страницу Робокассы.
 */
export const PROMO_RESERVATION_TTL_MS = 30 * 60 * 1000;

export type PromoCodeRecord = {
  id: string;
  /** HMAC-SHA256 от нормализованного кода: сам код в базе не хранится. */
  codeHash: string;
  /** Первые и последние символы для списка админки: узнать код, не раскрывая его целиком. */
  codeHint: string;
  /** Понятное человеку название, например «Черная пятница 2026». */
  label: string;
  discountPercent: number;
  /** Пустой список — все платные тарифы. */
  plans: PromoPlanId[];
  startsAt: string | null;
  endsAt: string | null;
  /** 0 — без общего лимита применений. */
  maxRedemptions: number;
  /** Сколько раз один аккаунт может применить код; 1 по умолчанию. */
  maxPerUser: number;
  enabled: boolean;
  /** Удаление мягкое: история погашений и счета остаются, а код больше не принимается. */
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PromoRedemptionStatus = "reserved" | "applied" | "released";

export type PromoRedemption = {
  id: string;
  codeId: string;
  userId: string;
  /** Счёт Робокассы, к которому относится применение. */
  invId: number;
  status: PromoRedemptionStatus;
  discountPercent: number;
  baseAmount: number;
  amount: number;
  createdAt: string;
  expiresAt: string;
  appliedAt: string | null;
};

export type PromoUsageCounts = {
  /** Оплаченные применения. */
  applied: number;
  /** Действующие резервы по неоплаченным счетам. */
  reserved: number;
  /** Сколько раз этот аккаунт уже применил или зарезервировал код. */
  usedByUser: number;
};

export type PromoCodeStatus =
  | "active"
  | "scheduled"
  | "expired"
  | "disabled"
  | "used_up"
  | "deleted";

export type PromoRefusalReason =
  | "not_found"
  | "deleted"
  | "disabled"
  | "not_started"
  | "expired"
  | "sold_out"
  | "plan"
  | "user_limit";

/** Отказ применения. Технический `reason` пишется в лог, человеку показывается текст ниже. */
export class PromoRefusal extends Error {
  constructor(readonly reason: PromoRefusalReason) {
    super("promo refused: " + reason);
    this.name = "PromoRefusal";
  }
}

export function isPromoPlan(value: string): value is PromoPlanId {
  return (PROMO_PLANS as readonly string[]).includes(value);
}

/**
 * Код нечувствителен к регистру, пробелам, дефисам и подчёркиваниям: человек, скопировавший
 * «nest-2026» из письма, не должен получить «не подошёл» из-за регистра.
 */
export function normalizePromoCode(raw: string) {
  return raw.trim().toUpperCase().replace(/[\s_-]+/g, "");
}

/** После нормализации код — только латиница и цифры: кириллица и спецсимволы не принимаются. */
export function isValidPromoCodeShape(normalized: string) {
  return normalized.length >= PROMO_CODE_MIN_LENGTH
    && normalized.length <= PROMO_CODE_MAX_LENGTH
    && /^[A-Z0-9]+$/.test(normalized);
}

/**
 * Подсказка для админки. Короткие коды маскируются сильнее: по «AB…C» нельзя восстановить
 * трёхсимвольный код, а по первым четырём символам — можно.
 */
export function promoCodeHint(normalized: string) {
  if (!normalized) return "";
  if (normalized.length <= 4) return normalized.slice(0, 1) + "…" + normalized.slice(-1);
  if (normalized.length <= 7) return normalized.slice(0, 2) + "…" + normalized.slice(-1);
  return normalized.slice(0, 3) + "…" + normalized.slice(-2);
}

/** Планы из запроса админки: без повторов и только существующие платные тарифы. */
export function promoPlansFromInput(input: readonly string[] | undefined): PromoPlanId[] {
  const plans: PromoPlanId[] = [];
  for (const item of input ?? []) {
    const plan = item.trim().toLowerCase();
    if (isPromoPlan(plan) && !plans.includes(plan)) plans.push(plan);
  }
  return plans;
}

export function promoPlansToStorage(plans: readonly PromoPlanId[]) {
  return plans.join(",");
}

export function promoPlansFromStorage(raw: string | null | undefined): PromoPlanId[] {
  return promoPlansFromInput((raw ?? "").split(","));
}

export function promoAppliesToPlan(code: Pick<PromoCodeRecord, "plans">, plan: PlanId): boolean {
  if (plan === "free" || !isPromoPlan(plan)) return false;
  return code.plans.length === 0 || code.plans.includes(plan);
}

function instant(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Статус для админки. Он же определяет, примет ли код оплата: `active` — единственный
 * статус, при котором предпросмотр и счёт соглашаются применить скидку.
 */
export function promoStatus(
  code: PromoCodeRecord,
  usage: PromoUsageCounts,
  now = new Date(),
): PromoCodeStatus {
  if (code.deletedAt) return "deleted";
  if (!code.enabled) return "disabled";
  // Испорченная дата окончания закрывает код, а не делает его вечным: ошибка оператора не
  // должна превращаться в бессрочную скидку.
  if (code.endsAt && instant(code.endsAt) === null) return "disabled";
  const starts = instant(code.startsAt);
  if (starts !== null && now.getTime() < starts) return "scheduled";
  const ends = instant(code.endsAt);
  if (ends !== null && now.getTime() > ends) return "expired";
  if (code.maxRedemptions > 0 && usage.applied + usage.reserved >= code.maxRedemptions) return "used_up";
  return "active";
}

/**
 * Причина отказа или null. Все ограничения проверяются на сервере заново — и в предпросмотре,
 * и при создании счёта, — поэтому подписанный токен не может «пронести» просроченный код.
 */
export function promoRefusal(
  code: PromoCodeRecord,
  plan: PlanId,
  usage: PromoUsageCounts,
  now = new Date(),
): PromoRefusalReason | null {
  if (code.deletedAt) return "deleted";
  if (!code.enabled) return "disabled";
  if (code.endsAt && instant(code.endsAt) === null) return "disabled";
  const starts = instant(code.startsAt);
  if (starts !== null && now.getTime() < starts) return "not_started";
  const ends = instant(code.endsAt);
  if (ends !== null && now.getTime() > ends) return "expired";
  if (!promoAppliesToPlan(code, plan)) return "plan";
  if (code.maxRedemptions > 0 && usage.applied + usage.reserved >= code.maxRedemptions) return "sold_out";
  if (code.maxPerUser > 0 && usage.usedByUser >= code.maxPerUser) return "user_limit";
  return null;
}

function percent(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(PROMO_MAX_DISCOUNT_PERCENT, Math.trunc(value)));
}

/**
 * Цена со скидкой. База — цена тарифа до скидки; скидка промокода не суммируется со скидкой
 * тарифа. Минимум 1 ₽ — ограничение Робокассы, поэтому «−100%» не превращается в нулевой счёт.
 */
export function promoPrice(input: {
  baseAmount: number;
  planDiscountPercent: number;
  promoDiscountPercent: number;
}) {
  const baseAmount = Math.max(0, Math.round(input.baseAmount));
  const planDiscountPercent = percent(input.planDiscountPercent);
  const promoDiscountPercent = percent(input.promoDiscountPercent);
  const effectiveDiscountPercent = Math.max(planDiscountPercent, promoDiscountPercent);
  const amount = Math.max(1, Math.round(baseAmount * (100 - effectiveDiscountPercent) / 100));
  return {
    amount,
    effectiveDiscountPercent,
    planDiscountPercent,
    promoDiscountPercent,
    savings: Math.max(0, baseAmount - amount),
  };
}

/** Сообщение человеку после отказа уже с проверенным токеном: перечислять коды нечем. */
export function promoRefusalMessage(reason: PromoRefusalReason): string {
  switch (reason) {
    case "sold_out": return "Промокод уже использован";
    case "plan": return "Промокод не действует на этот тариф";
    case "user_limit": return "Вы уже использовали этот промокод";
    case "not_started": return "Промокод ещё не начал действовать";
    case "expired": return "Срок действия промокода закончился";
    case "disabled": return "Промокод отключён";
    default: return "Промокод не подошёл или уже не действует";
  }
}

/** Строка админки. Секретов здесь нет: только подсказка кода и счётчики. */
export function promoAdminView(code: PromoCodeRecord, usage: PromoUsageCounts, now = new Date()) {
  return {
    id: code.id,
    codeHint: code.codeHint,
    label: code.label,
    discountPercent: code.discountPercent,
    plans: code.plans,
    startsAt: code.startsAt,
    endsAt: code.endsAt,
    maxRedemptions: code.maxRedemptions,
    maxPerUser: code.maxPerUser,
    enabled: code.enabled,
    status: promoStatus(code, usage, now),
    applied: usage.applied,
    reserved: usage.reserved,
    remaining: code.maxRedemptions > 0
      ? Math.max(0, code.maxRedemptions - usage.applied - usage.reserved)
      : null,
    createdAt: code.createdAt,
    updatedAt: code.updatedAt,
    deletedAt: code.deletedAt,
  };
}

export type PromoAdminView = ReturnType<typeof promoAdminView>;
