import { planBasePriceFor, planDiscountFor, planPriceFor, type PayPeriod, type Plan, type PlanId } from "./billing-api";

/**
 * «Бизнес» продаётся по счёту: сумму в интерфейсе не показываем — так же, как на странице
 * «Тарифы». Цены остальных тарифов приходят с сервера и выводятся как есть.
 */
export function isInvoicePlan(planId: PlanId): boolean {
  return planId === "enterprise";
}

/** Цена тарифа для карточки: у «Бизнеса» суммы нет, остаётся подпись «по счёту». */
export function planPriceText(plan: Plan, period: PayPeriod = "month"): string {
  return isInvoicePlan(plan.id) ? "" : planPriceFor(plan, period);
}

export function planBasePriceText(plan: Plan, period: PayPeriod = "month"): string {
  return isInvoicePlan(plan.id) ? "" : planBasePriceFor(plan, period);
}

export function planDiscountText(plan: Plan, period: PayPeriod = "month"): number {
  return isInvoicePlan(plan.id) ? 0 : planDiscountFor(plan, period);
}
