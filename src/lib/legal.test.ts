import { describe, expect, it } from "vitest";
import { isLegalPath, legalDoc, legalDocFromPath, legalPath, requisite } from "./legal";

describe("legal routes", () => {
  it("builds paths and recognizes only legal URLs", () => {
    expect(legalPath("offer")).toBe("/legal/offer");
    expect(isLegalPath("/legal")).toBe(true);
    expect(isLegalPath("/legal/offer/")).toBe(true);
    expect(isLegalPath("/legally")).toBe(false);
    expect(legalDocFromPath("/legal/privacy/")).toBe("privacy");
    expect(legalDocFromPath("/legal/security")).toBe("security");
    expect(legalDocFromPath("/legal/ai/")).toBe("ai");
    expect(legalDocFromPath("/legal/publishing")).toBe("publishing");
    expect(legalDocFromPath("/legal/dpa")).toBe("dpa");
    expect(legalDocFromPath("/legal/unknown")).toBeNull();
  });

  it("returns document metadata and marks missing requisites", () => {
    expect(legalDoc("offer").title).toBe("Публичная оферта");
    expect(legalDoc("security").title).toBe("Безопасность платформы");
    expect(legalDoc("ai").title).toBe("Условия использования ИИ");
    expect(legalDoc("ai").updated).toBe("22 декабря 2026 г.");
    expect(legalDoc("publishing").title).toBe("Условия публикации");
    expect(legalDoc("dpa").title).toBe("Поручение на обработку персональных данных");
    expect(legalDoc("dpa").group).toBe("Данные");
    expect(requisite("  Иван ", "ФИО")).toEqual({ pending: false, text: "Иван" });
    expect(requisite("   ", "ФИО")).toEqual({ pending: true, text: "ФИО" });
  });
});
