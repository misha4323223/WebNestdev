import { describe, expect, it } from "vitest";
import type { OwnerOrganization } from "../../lib/organizations-api";
import { paidAfterPilot, pilotSeats, summarizePilots } from "./pilot-view";

function makeOrg(input: {
  planId: string;
  status: string;
  pilot: "active" | "finished" | null;
  seatLimit?: number | null;
  seats?: number;
  members?: number;
  planName?: string;
}): OwnerOrganization {
  return {
    organization: { billingPlanId: input.planId },
    billing: { planId: input.planId, status: input.status, seats: input.seats ?? 0, planName: input.planName ?? "Тариф" },
    usage: { seatLimit: input.seatLimit === undefined ? 5 : input.seatLimit },
    membersCount: input.members ?? 1,
    pilot: input.pilot ? { department: "Продажи", startsAt: "2026-12-01T00:00:00.000Z", endsAt: "2026-12-15T00:00:00.000Z", status: input.pilot } : null,
  } as unknown as OwnerOrganization;
}

describe("учёт участников и продажи после пилота", () => {
  it("лимит участников берётся из тарифа компании, иначе пять мест", () => {
    expect(pilotSeats(makeOrg({ planId: "pilot", status: "active", pilot: "active", seatLimit: 5 }))).toBe(5);
    expect(pilotSeats(makeOrg({ planId: "corp", status: "active", pilot: "finished", seatLimit: null, seats: 50 }))).toBe(50);
    expect(pilotSeats(makeOrg({ planId: "pilot", status: "active", pilot: "active", seatLimit: null, seats: 0 }))).toBe(5);
  });

  it("оплатой после пилота считается только подтверждённый тариф, а не ручное продление", () => {
    expect(paidAfterPilot(makeOrg({ planId: "premium", status: "active", pilot: "finished" }))).toBe(true);
    expect(paidAfterPilot(makeOrg({ planId: "pilot", status: "grace", pilot: "finished" }))).toBe(false);
    expect(paidAfterPilot(makeOrg({ planId: "manual", status: "active", pilot: "finished" }))).toBe(false);
    expect(paidAfterPilot(makeOrg({ planId: "pilot", status: "active", pilot: "active" }))).toBe(false);
  });

  it("сводка считает пилоты, оплаты после пилота и участников", () => {
    const orgs = [
      makeOrg({ planId: "pilot", status: "pilot", pilot: "active", members: 3 }),
      makeOrg({ planId: "premium", status: "active", pilot: "finished", members: 4, planName: "Премиум" }),
      makeOrg({ planId: "pilot", status: "overdue", pilot: "finished", members: 2 }),
      makeOrg({ planId: "pro", status: "active", pilot: null, members: 9 }),
    ];
    expect(summarizePilots(orgs)).toEqual({ total: 3, active: 1, finished: 2, converted: 1, participants: 9 });
  });
});
