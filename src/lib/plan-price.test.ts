import { describe, expect, it } from "vitest";
import type { Plan } from "./billing-api";
import { isInvoicePlan, planBasePriceText, planDiscountText, planPriceText } from "./plan-price";

function plan(id: Plan["id"], priceLabel: string, annualPriceLabel = priceLabel) {
  return { id, priceLabel, annualPriceLabel, basePriceLabel: priceLabel, discountPercent: 20, annualDiscountPercent: 0 } as unknown as Plan;
}

describe("цена тарифа «Бизнес»", () => {
  it("у «Бизнеса» суммы нет — как на странице «Тарифы»", () => {
    const enterprise = plan("enterprise", "4 990 ₽", "49 900 ₽");
    expect(isInvoicePlan(enterprise.id)).toBe(true);
    expect(planPriceText(enterprise, "month")).toBe("");
    expect(planPriceText(enterprise, "year")).toBe("");
    expect(planBasePriceText(enterprise, "month")).toBe("");
    expect(planDiscountText(enterprise, "month")).toBe(0);
  });

  it("у остальных тарифов цена остаётся", () => {
    const pro = plan("pro", "990 ₽", "11 880 ₽");
    expect(isInvoicePlan(pro.id)).toBe(false);
    expect(planPriceText(pro, "month")).toBe("990 ₽");
    expect(planPriceText(pro, "year")).toBe("11 880 ₽");
    expect(planDiscountText(pro, "month")).toBe(20);
  });
});
