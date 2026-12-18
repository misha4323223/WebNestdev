import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BillingData } from "../../lib/billing-api";

const billing = {
  plans: [
    {
      id: "pro",
      name: "Плюс",
      tagline: "Для регулярной разработки",
      description: "Для регулярной разработки",
      audience: "",
      recommended: true,
      limits: {
        projects: 6,
        agentRunsPerDay: null,
        browserChecksPerDay: null,
        webSearchesPerDay: 0,
        agentCreditsPerMonth: 8_000,
      },
      features: ["8 000 кредитов на агента в месяц"],
      details: [],
    },
  ],
  plan: "pro",
  limits: {
    projects: 6,
    agentRunsPerDay: null,
    browserChecksPerDay: null,
    webSearchesPerDay: 0,
    storageBytes: 1_000,
    databaseBytes: 0,
    agentCreditsPerMonth: 8_000,
  },
  usage: { date: "2026-12-18", weekStart: "2026-12-14", agentRuns: 0, agentRunsWeek: 0, browserChecks: 0, webSearches: 0 },
  credits: { month: "2026-12", used: 0, planLimit: 8_000, limit: 8_000, purchased: 0, remaining: 8_000 },
  storage: { usedBytes: 0, limitBytes: 1_000, state: "ok", projects: [] },
  cost: {
    date: "2026-12-18",
    runs: 0,
    promptTokens: 0,
    completionTokens: 0,
    cachedPromptTokens: 0,
    exact: true,
    pricesConfigured: true,
    costEstimate: null,
    currency: "RUB",
    models: [],
    lastRun: null,
  },
  paymentsEnabled: true,
  creditTopUp: {
    pricePer1000Rub: 220,
    pricePer1000Label: "220 ₽",
    minCredits: 1_000,
    maxCredits: 100_000,
    minAmountRub: 220,
    maxAmountRub: 22_000,
    currency: "RUB",
  },
  creditPurchases: [],
  subscription: {
    plan: "pro",
    planName: "Плюс",
    priceLabel: "1 200 ₽",
    status: "active",
    startedAt: "2026-12-18T00:00:00.000Z",
    renewsAt: "2027-01-18T00:00:00.000Z",
    paymentConnected: true,
    autoRenew: false,
    amountRub: 1_200,
    recurringAvailable: false,
  },
} as unknown as BillingData;

vi.mock("../../lib/billing-api", async importOriginal => {
  const actual = await importOriginal<typeof import("../../lib/billing-api")>();
  return { ...actual, getBilling: vi.fn(async () => billing) };
});

import { SubscriptionPage } from "./SubscriptionPage";

describe("SubscriptionPage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("открывает окно докупки кредитов из обзора тарифов", async () => {
    render(<SubscriptionPage onBack={() => {}} selectedPlanId={null} onSelectPlan={() => {}} />);

    const buttons = await screen.findAllByRole("button", { name: /Докупить кредиты/ });
    expect(document.querySelector(".credit-topup-modal")).toBeNull();

    fireEvent.click(buttons[0]);

    expect(document.querySelector(".credit-topup-modal")).not.toBeNull();
    expect(screen.getByText("Сколько кредитов")).toBeTruthy();
    expect(screen.getByText("К оплате")).toBeTruthy();
  });
});
