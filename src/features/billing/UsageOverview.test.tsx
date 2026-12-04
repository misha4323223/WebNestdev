import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { BillingData } from "../../lib/billing-api";
import { UsageOverview } from "./UsageOverview";

function billing(overrides: Partial<BillingData> = {}): BillingData {
  return {
    plans: [],
    plan: "pro",
    limits: {
      projects: 10,
      agentRunsPerDay: null,
      agentRunsPerWeek: null,
      browserChecksPerDay: null,
      webSearchesPerDay: 0,
      storageBytes: 1000,
      databaseBytes: 0,
    },
    usage: {
      date: "2026-12-03",
      weekStart: "2026-12-01",
      agentRuns: 0,
      agentRunsWeek: 0,
      browserChecks: 0,
      webSearches: 0,
    },
    credits: { month: "2026-12", used: 90, planLimit: 100, limit: 100, purchased: 0, remaining: 10 },
    storage: { usedBytes: 900, limitBytes: 1000, state: "warning", projects: [] },
    cost: {
      date: "2026-12-03",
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
    ...overrides,
  };
}

describe("UsageOverview", () => {
  it("показывает остаток кредитов и предупреждение о заполненном хранилище", () => {
    render(<UsageOverview billing={billing()} paid onTopUp={() => {}} />);

    expect(screen.getByText(/Осталось/)).toBeTruthy();
    expect(screen.getByText(/Место заканчивается/)).toBeTruthy();
    expect(document.querySelectorAll(".usage-resource.is-warning")).toHaveLength(2);
  });

  it("без оплаченного тарифа не предлагает докупить кредиты", () => {
    const onTopUp = vi.fn();
    render(<UsageOverview billing={billing()} paid={false} onTopUp={onTopUp} />);

    expect(screen.queryByRole("button", { name: /Докупить кредиты/ })).toBeNull();
    fireEvent.click(document.body);
    expect(onTopUp).not.toHaveBeenCalled();
  });

  it("на бесплатном тарифе показывает недельный лимит запусков вместо кредитов", () => {
    const data = billing({
      plan: "free",
      credits: undefined,
      limits: {
        projects: 3,
        agentRunsPerDay: null,
        agentRunsPerWeek: 10,
        browserChecksPerDay: null,
        webSearchesPerDay: 0,
        storageBytes: 1000,
        databaseBytes: 0,
      },
      usage: {
        date: "2026-12-03",
        weekStart: "2026-12-01",
        agentRuns: 4,
        agentRunsWeek: 4,
        browserChecks: 0,
        webSearches: 0,
      },
    });

    render(<UsageOverview billing={data} paid={false} />);

    expect(screen.getByText(/Запуски на неделе/)).toBeTruthy();
    expect(screen.getByText("4 / 10")).toBeTruthy();
    expect(screen.getByText(/10 запусков в неделю/)).toBeTruthy();
  });

  it("показывает строки моделей NestDev и честную пустоту за день", () => {
    render(<UsageOverview billing={billing()} paid={false} />);

    expect(screen.getByText("NestDev Mini")).toBeTruthy();
    expect(screen.getByText("NestDev Max")).toBeTruthy();
    expect(screen.getByText(/Сегодня запусков на моделях NestDev ещё не было/)).toBeTruthy();
  });
});
