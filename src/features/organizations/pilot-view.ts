import type { OwnerOrganization } from "../../lib/organizations-api";

/** Места пробного периода по умолчанию: до пяти участников. */
export const PILOT_DEFAULT_SEATS = 5;

/** Лимит участников пробного периода: из тарифа компании, для компании без тарифа — пять мест. */
export function pilotSeats(org: OwnerOrganization): number {
  if (org.usage.seatLimit !== null && org.usage.seatLimit > 0) return org.usage.seatLimit;
  return org.billing.seats > 0 ? org.billing.seats : PILOT_DEFAULT_SEATS;
}

/** Компания перешла на платный тариф после пробного периода (счёт подтверждён, не ручное продление). */
export function paidAfterPilot(org: OwnerOrganization): boolean {
  if (org.pilot?.status !== "finished") return false;
  const planId = org.organization.billingPlanId || org.billing.planId;
  return planId !== "pilot" && planId !== "manual" && planId !== "" && org.billing.status !== "unpaid";
}

export type PilotSummary = {
  total: number;
  active: number;
  finished: number;
  converted: number;
  participants: number;
};

/** Сводка по пробным периодам для кабинета владельца платформы: участники и продажи после пробного периода. */
export function summarizePilots(orgs: OwnerOrganization[]): PilotSummary {
  const withPilot = orgs.filter(org => org.pilot);
  return {
    total: withPilot.length,
    active: withPilot.filter(org => org.pilot?.status === "active").length,
    finished: withPilot.filter(org => org.pilot?.status === "finished").length,
    converted: withPilot.filter(org => paidAfterPilot(org)).length,
    participants: withPilot.reduce((sum, org) => sum + org.membersCount, 0),
  };
}
