import { describe, expect, it } from "vitest";
import { LANDING_PAGES, isLandingPagePath, landingPage } from "./landing-pages";

// Сравнений с другими платформами на страницах быть не должно: пишем только о возможностях NestDev.
const COMPETITOR = /lovable|bolt\.new|bolt new|cursor|replit|v0\.dev|windsurf|alternativa/i;

describe("посадочные страницы", () => {
  it("пять страниц с уникальными адресами, заголовками и описаниями", () => {
    expect(LANDING_PAGES.map(page => page.path)).toEqual([
      "/sozdat-sajt-besplatno",
      "/landing-ai",
      "/internet-magazin-ai",
      "/ai-ide",
      "/vibe-coding",
    ]);
    expect(new Set(LANDING_PAGES.map(page => page.h1)).size).toBe(LANDING_PAGES.length);
    expect(new Set(LANDING_PAGES.map(page => page.title)).size).toBe(LANDING_PAGES.length);
    for (const page of LANDING_PAGES) {
      expect(page.title.length, page.path).toBeLessThanOrEqual(80);
      expect(page.description.length, page.path).toBeGreaterThan(40);
      expect(page.description.length, page.path).toBeLessThanOrEqual(200);
      expect(page.image.startsWith("/landing/"), page.path).toBe(true);
      expect(page.faq.length, page.path).toBeGreaterThanOrEqual(3);
      expect(page.prompts.length, page.path).toBeGreaterThanOrEqual(4);
      expect(page.prompts.length, page.path).toBeLessThanOrEqual(5);
    }
  });

  it("не упоминает другие платформы", () => {
    expect(JSON.stringify(LANDING_PAGES)).not.toMatch(COMPETITOR);
  });

  it("находит страницу по адресу и не зависит от косой черты на конце", () => {
    expect(isLandingPagePath("/ai-ide")).toBe(true);
    expect(isLandingPagePath("/ai-ide/")).toBe(true);
    expect(isLandingPagePath("/ai-idex")).toBe(false);
    expect(landingPage("/vibe-coding/")?.path).toBe("/vibe-coding");
    expect(landingPage("/alternativa-lovable-bolt")).toBeUndefined();
  });

  it("связанные ссылки ведут только на существующие страницы", () => {
    for (const page of LANDING_PAGES) {
      for (const related of page.related) {
        expect(landingPage(related), related).toBeDefined();
        expect(related, page.path).not.toBe(page.path);
      }
    }
  });
});
