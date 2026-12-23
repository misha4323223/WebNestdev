import { accountPlanFor } from "../billing/store.js";
import { isOrganizationSubject, organizationBillingInfo } from "../organizations/subject.js";
import { creditPoolFor, type PlanId } from "./plans.js";

/**
 * Тариф и пул кредитов для биллингового субъекта: `org:<id>` — тариф компании
 * (её уровень «Плюс»/«Премиум» и пул кредитов), иначе — подписка личного аккаунта.
 * Один вход для инструментов, usage-store и проверок квот.
 */
export async function planForSubject(subject: string): Promise<PlanId> {
  if (!isOrganizationSubject(subject)) return accountPlanFor(subject);
  const info = await organizationBillingInfo(subject);
  return info ? info.limits.level : "free";
}

export async function creditPoolForSubject(subject: string, plan: PlanId): Promise<number> {
  if (isOrganizationSubject(subject)) {
    const info = await organizationBillingInfo(subject);
    if (info) return info.limits.creditsPerMonth;
  }
  return creditPoolFor(plan);
}
