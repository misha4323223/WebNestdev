import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CompanyBillingSettings, CompanyPlan } from "./billing-settings.js";
import type { Organization } from "./types.js";

/**
 * Уровни тарифа компании: «Плюс» (pro), «Премиум» (team) и «Интерпрайз» (enterprise).
 * Уровень задаёт лимиты из каталога; у «Интерпрайза» места не ограничены.
 */
process.env.WEBNESTDEV_STORAGE = "json";
const root = await mkdtemp(path.join(tmpdir(), "org-levels-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const {
  companyPlanLevel,
  DEFAULT_PLAN_CREDITS,
  DEFAULT_SELLER,
  saveCompanyBillingSettings,
} = await import("./billing-settings.js");
const {
  companyBillingSummary,
  companyLimits,
  pilotPhaseStatus,
  PILOT_CREDITS,
  PILOT_LEVEL,
  PILOT_PROJECTS,
  PILOT_SEATS,
} = await import("./billing-state.js");
const { PLAN_CATALOG } = await import("../account/plans.js");

test.after(async () => {
  await rm(root, { recursive: true, force: true });
});

function org(overrides: Partial<Organization> = {}): Organization {
  const now = "2026-12-23T10:00:00.000Z";
  return {
    id: "org_levels", name: "ООО «Уровни»", createdBy: "user-1", createdAt: now, updatedAt: now,
    billingPlanId: "pilot", billingPeriod: "pilot", billingSeats: 5, paidUntil: "2027-01-06T10:00:00.000Z",
    ...overrides,
  };
}

const plans: CompanyPlan[] = [
  { id: "plus", name: "Плюс", description: "", monthlyPriceRub: 0, yearlyPriceRub: 0, seats: 5, projects: 6, level: "pro", creditsPerMonth: 8_000, active: true },
  { id: "premium", name: "Премиум", description: "", monthlyPriceRub: 0, yearlyPriceRub: 0, seats: 5, projects: 9, level: "team", creditsPerMonth: 16_000, active: true },
  { id: "corp", name: "Интерпрайз", description: "", monthlyPriceRub: 0, yearlyPriceRub: 0, seats: 50, projects: 6, level: "enterprise", creditsPerMonth: 32_000, active: true },
];

const settings: CompanyBillingSettings = {
  seller: DEFAULT_SELLER,
  plans,
  graceDays: 3,
  updatedAt: new Date(0).toISOString(),
};

test("уровень компании принимает pro, team и enterprise, неизвестное значение становится pro", () => {
  assert.equal(companyPlanLevel("pro"), "pro");
  assert.equal(companyPlanLevel("team"), "team");
  assert.equal(companyPlanLevel("enterprise"), "enterprise");
  assert.equal(companyPlanLevel("gold"), "pro");
  assert.equal(companyPlanLevel(undefined), "pro");
  assert.deepEqual(DEFAULT_PLAN_CREDITS, { pro: 8_000, team: 16_000, enterprise: 32_000 });
});

test("cleanPlans сохраняет enterprise и подставляет кредиты уровня по умолчанию", async () => {
  const saved = await saveCompanyBillingSettings({
    plans: [
      { id: "corp", name: "Интерпрайз", monthlyPriceRub: 0, yearlyPriceRub: 0, seats: 50, projects: 6, level: "enterprise" },
      { id: "old", name: "Старый", monthlyPriceRub: 0, yearlyPriceRub: 0, seats: 3, projects: 3, level: "gold" },
    ],
  });
  const corp = saved.plans.find(plan => plan.id === "corp");
  assert.equal(corp?.level, "enterprise");
  assert.equal(corp?.creditsPerMonth, 32_000);
  assert.equal(saved.plans.find(plan => plan.id === "old")?.level, "pro");
  assert.equal(saved.plans.find(plan => plan.id === "old")?.creditsPerMonth, 8_000);
});

test("лимиты компании зависят от уровня: enterprise без лимита мест, team — 5 мест", () => {
  const pro = companyLimits(org({ billingPlanId: "plus", billingSeats: 2 }), settings);
  assert.deepEqual(pro, { seats: 5, projects: 6, level: "pro", creditsPerMonth: 8_000 });

  const team = companyLimits(org({ billingPlanId: "premium", billingSeats: 10 }), settings);
  assert.deepEqual(team, { seats: 10, projects: 9, level: "team", creditsPerMonth: 16_000 });

  const enterprise = companyLimits(org({ billingPlanId: "corp", billingSeats: 100 }), settings);
  assert.equal(enterprise.seats, null, "у «Интерпрайза» мест без ограничения");
  assert.equal(enterprise.level, "enterprise");
  assert.equal(enterprise.projects, 6);
  assert.equal(enterprise.creditsPerMonth, 32_000);
  assert.equal(PLAN_CATALOG.enterprise.limits.storageBytes, 53_687_091_200, "50 ГБ хранилища");
});

test("пилот и ручное продление остаются на уровне pro с пятью местами", () => {
  const pilot = companyLimits(org(), settings);
  assert.deepEqual(pilot, { seats: PILOT_SEATS, projects: PILOT_PROJECTS, level: PILOT_LEVEL, creditsPerMonth: PILOT_CREDITS });
  assert.equal(pilot.seats, 5);
  assert.equal(pilot.projects, 3);
  assert.equal(pilot.level, "pro");
  assert.equal(pilot.creditsPerMonth, 4_000);

  const manual = companyLimits(org({ billingPlanId: "manual", billingSeats: 0 }), settings);
  assert.equal(manual.level, "pro");
  assert.equal(manual.seats, PILOT_SEATS);
  assert.equal(manual.creditsPerMonth, 8_000);
});

test("сводка компании в API отдаёт seats: 0 для уровня enterprise", () => {
  const summary = companyBillingSummary(org({ billingPlanId: "corp", billingSeats: 50 }), settings, Date.parse("2026-12-23T10:00:00.000Z"));
  assert.equal(summary.level, "enterprise");
  assert.equal(summary.seats, 0, "0 в API значит «без ограничения мест», как projectsLimit: 0");
  assert.equal(summary.creditsPerMonth, 32_000);

  const teamSummary = companyBillingSummary(org({ billingPlanId: "premium", billingSeats: 0 }), settings, Date.parse("2026-12-23T10:00:00.000Z"));
  assert.equal(teamSummary.level, "team");
  assert.equal(teamSummary.seats, 5);
});

test("пилот завершается после оплаты тарифа или окончания срока", () => {
  const endsAt = "2027-01-06T10:00:00.000Z";
  const now = Date.parse("2026-12-23T10:00:00.000Z");
  assert.equal(pilotPhaseStatus(org(), { endsAt }, now), "active");
  assert.equal(pilotPhaseStatus(org({ billingPlanId: "premium" }), { endsAt }, now), "finished", "после оплаты тарифа пилот больше не идёт");
  assert.equal(pilotPhaseStatus(org({ billingPlanId: "manual" }), { endsAt }, now), "finished");
  assert.equal(pilotPhaseStatus(org(), { endsAt }, Date.parse("2027-01-07T10:00:00.000Z")), "finished");
});
