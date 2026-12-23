import { DEFAULT_PLAN_CREDITS, type CompanyBillingSettings, type CompanyPlan, type CompanyPlanLevel } from "./billing-settings.js";
import type { Organization } from "./types.js";

/** Статус оплаты компании и режим доступа к её проектам. */
export type CompanyBillingStatus =
  | "pilot"
  | "active"
  | "expiring"
  | "grace"
  | "overdue"
  | "blocked"
  | "unpaid";

export type CompanyAccessMode = "full" | "readonly" | "billing_only";

export const PILOT_DAYS = 14;
export const PILOT_SEATS = 5;
export const PILOT_PROJECTS = 3;
/** Пилот идёт на уровне «Плюс» с урезанным пулом кредитов. */
export const PILOT_LEVEL: CompanyPlanLevel = "pro";
export const PILOT_CREDITS = 4_000;
export const OVERDUE_READONLY_DAYS = 14;
export const EXPIRING_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type CompanyLimits = { seats: number | null; projects: number; level: CompanyPlanLevel; creditsPerMonth: number };

/** Пилот — часть тарифа: он активен только на пробном тарифе компании и до даты окончания. */
export function pilotPhaseStatus(org: Pick<Organization, "billingPlanId">, pilot: { endsAt: string }, now = Date.now()): "active" | "finished" {
  return org.billingPlanId === "pilot" && Date.parse(pilot.endsAt) > now ? "active" : "finished";
}

export function billingPlan(settings: CompanyBillingSettings, org: Organization): CompanyPlan | null {
  return settings.plans.find(plan => plan.id === org.billingPlanId) ?? null;
}

/** Лимиты компании: из тарифа, для пилота — фиксированные, для ручного продления — места из организации. */
export function companyLimits(org: Organization, settings: CompanyBillingSettings): CompanyLimits {
  if (org.billingPlanId === "pilot") {
    return { seats: Math.max(1, org.billingSeats || PILOT_SEATS), projects: PILOT_PROJECTS, level: PILOT_LEVEL, creditsPerMonth: PILOT_CREDITS };
  }
  const plan = billingPlan(settings, org);
  if (plan) {
    // Уровень «Интерпрайз» — компании без ограничения мест, число из тарифа не применяется.
    const seats = plan.level === "enterprise" ? null : Math.max(1, plan.seats, org.billingSeats || 0);
    return { seats, projects: plan.projects, level: plan.level, creditsPerMonth: plan.creditsPerMonth };
  }
  // Ручное продление и компании без тарифа работают на уровне «Плюс» с обычным пулом.
  return { seats: Math.max(1, org.billingSeats || PILOT_SEATS), projects: 0, level: "pro", creditsPerMonth: DEFAULT_PLAN_CREDITS.pro };
}

export type CompanyBillingSummary = {
  status: CompanyBillingStatus;
  accessMode: CompanyAccessMode;
  planId: string;
  planName: string;
  period: string;
  /** Места по тарифу; 0 — без ограничения мест (уровень «Интерпрайз»). */
  seats: number;
  projectsLimit: number;
  /** Уровень лимитов компании: «Плюс», «Премиум» или «Интерпрайз». */
  level: CompanyPlanLevel;
  /** Месячный пул кредитов компании. */
  creditsPerMonth: number;
  paidUntil: string | null;
  graceUntil: string | null;
  readonlyUntil: string | null;
  daysLeft: number | null;
  graceDays: number;
};

/**
 * От одной даты `paidUntil` зависят и статус, и доступ. Правила:
 *   активен → за 7 дней «скоро закончится» → льготные дни (всё работает)
 *   → 14 дней «только просмотр» → доступ к проектам закрыт, открыта оплата.
 */
export function companyBillingSummary(
  org: Organization,
  settings: CompanyBillingSettings,
  now = Date.now(),
): CompanyBillingSummary {
  const plan = billingPlan(settings, org);
  const limits = companyLimits(org, settings);
  const planName = org.billingPlanId === "pilot" ? "Пробный период"
    : org.billingPlanId === "manual" ? "Продлён вручную"
    : plan?.name ?? (org.billingPlanId || "Без тарифа");
  const graceMs = Math.max(0, settings.graceDays) * DAY_MS;
  const parsed = org.paidUntil ? Date.parse(org.paidUntil) : Number.NaN;
  const base: Omit<CompanyBillingSummary, "status" | "accessMode" | "daysLeft" | "graceUntil" | "readonlyUntil"> = {
    planId: org.billingPlanId || "",
    planName,
    period: org.billingPeriod || "",
    seats: limits.seats ?? 0,
    projectsLimit: limits.projects,
    level: limits.level,
    creditsPerMonth: limits.creditsPerMonth,
    paidUntil: Number.isFinite(parsed) ? new Date(parsed).toISOString() : null,
    graceDays: settings.graceDays,
  };
  if (!Number.isFinite(parsed)) {
    return { ...base, status: "unpaid", accessMode: "readonly", daysLeft: null, graceUntil: null, readonlyUntil: null };
  }
  const daysLeft = Math.ceil((parsed - now) / DAY_MS);
  if (now < parsed) {
    const status: CompanyBillingStatus = org.billingPlanId === "pilot" && org.billingPeriod === "pilot"
      ? "pilot"
      : daysLeft <= EXPIRING_DAYS ? "expiring" : "active";
    return { ...base, status, accessMode: "full", daysLeft, graceUntil: new Date(parsed + graceMs).toISOString(), readonlyUntil: new Date(parsed + graceMs + OVERDUE_READONLY_DAYS * DAY_MS).toISOString() };
  }
  const graceUntilMs = parsed + graceMs;
  const readonlyUntilMs = graceUntilMs + OVERDUE_READONLY_DAYS * DAY_MS;
  if (now < graceUntilMs) {
    return { ...base, status: "grace", accessMode: "full", daysLeft, graceUntil: new Date(graceUntilMs).toISOString(), readonlyUntil: new Date(readonlyUntilMs).toISOString() };
  }
  if (now < readonlyUntilMs) {
    return { ...base, status: "overdue", accessMode: "readonly", daysLeft, graceUntil: new Date(graceUntilMs).toISOString(), readonlyUntil: new Date(readonlyUntilMs).toISOString() };
  }
  return { ...base, status: "blocked", accessMode: "billing_only", daysLeft, graceUntil: new Date(graceUntilMs).toISOString(), readonlyUntil: new Date(readonlyUntilMs).toISOString() };
}

export function addDaysIso(baseMs: number, days: number): string {
  return new Date(baseMs + days * DAY_MS).toISOString();
}

export function addMonthsIso(baseMs: number, months: number): string {
  const date = new Date(baseMs);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString();
}

/** Следующий срок оплаты: продлеваем от текущего срока, если он ещё не истёк, иначе от сегодня. */
export function extendedPaidUntil(currentPaidUntil: string | null | undefined, months: number, now = Date.now()): string {
  const parsed = currentPaidUntil ? Date.parse(currentPaidUntil) : Number.NaN;
  const base = Number.isFinite(parsed) && parsed > now ? parsed : now;
  return addMonthsIso(base, months);
}
