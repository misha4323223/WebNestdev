import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../lib/i18n/locale";
import { translateFor } from "../../lib/i18n/translate";
import { starterFilters, starterItemsFor, templateKickoff, templateTier } from "./starters";

afterEach(() => setLocale("ru"));

describe("шаблоны внутренних инструментов", () => {
  it("на полке есть дашборд продаж, учёт заявок и отчёт для отдела", () => {
    const items = starterItemsFor("internal");
    expect(items.map(item => item.template.id)).toEqual(["sales", "requests", "report"]);
    for (const { template } of items) {
      expect(templateTier(template)).toBe("team");
      expect(template.whyKey).toBeTruthy();
    }
    expect(starterFilters.some(filter => filter.id === "internal")).toBe(true);
  });

  it("промпты и подписи переведены на русский и английский", () => {
    const items = starterItemsFor("internal");
    const { group, template } = items[0];
    const ru = translateFor("ru", template.promptKey);
    const en = translateFor("en", template.promptKey);
    expect(ru).toContain("Дашборд продаж");
    expect(ru).toContain("встроенной базе NestDev");
    expect(en).toContain("Sales dashboard");
    expect(en).toContain("built-in NestDev database");
    expect(en).not.toBe(ru);
    expect(templateKickoff(group, template)).toContain("Дашборд продаж");
    expect(translateFor("en", "home.template.requests.name")).toBe("Request tracking");
    expect(translateFor("en", "home.template.report.name")).toBe("Department report");
  });
});
