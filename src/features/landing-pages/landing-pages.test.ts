import { describe, expect, it } from "vitest";
import { en, ru } from "../../lib/i18n/messages";
import { LANDING_PAGES, isLandingPagePath, landingPage, landingPages } from "./landing-pages";

// Сравнений с другими платформами на страницах быть не должно: пишем только о возможностях NestDev.
const COMPETITOR = /lovable|bolt\.new|bolt new|cursor|replit|v0\.dev|windsurf|alternativa/i;
const CYRILLIC = /[А-Яа-яЁё]/;

describe("посадочные страницы", () => {
  it("пятнадцать страниц с уникальными адресами, заголовками и описаниями", () => {
    expect(LANDING_PAGES.map(page => page.path)).toEqual([
      "/sozdat-sajt-besplatno",
      "/landing-ai",
      "/internet-magazin-ai",
      "/sajt-dlya-salona-krasoty",
      "/sajt-dlya-fotostudii",
      "/sajt-vizitka",
      "/sajt-dlya-kompanii",
      "/sajt-dlya-uslug",
      "/sajt-dostavki-edy",
      "/sajt-dlya-proizvodstva",
      "/sozdat-veb-prilozhenie",
      "/sozdat-crm",
      "/sozdat-igru",
      "/ai-ide",
      "/vibe-coding",
    ]);
    expect(new Set(LANDING_PAGES.map(page => page.h1)).size).toBe(LANDING_PAGES.length);
    expect(new Set(LANDING_PAGES.map(page => page.title)).size).toBe(LANDING_PAGES.length);
    for (const page of LANDING_PAGES) {
      expect(page.title.length, page.path).toBeLessThanOrEqual(60);
      expect(page.description.length, page.path).toBeGreaterThanOrEqual(70);
      expect(page.description.length, page.path).toBeLessThanOrEqual(160);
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

  it("английская версия повторяет структуру русской и не содержит русского текста", () => {
    const pagesEn = landingPages("en");
    expect(pagesEn.map(page => page.path)).toEqual(LANDING_PAGES.map(page => page.path));
    expect(pagesEn.map(page => page.audience)).toEqual(LANDING_PAGES.map(page => page.audience));
    expect(pagesEn.map(page => page.related)).toEqual(LANDING_PAGES.map(page => page.related));
    expect(pagesEn.map(page => page.image)).toEqual(LANDING_PAGES.map(page => page.image));
    for (const page of pagesEn) {
      expect(page.title.length, page.path).toBeLessThanOrEqual(80);
      expect(page.description.length, page.path).toBeGreaterThan(40);
      expect(page.description.length, page.path).toBeLessThanOrEqual(200);
      expect(page.faq.length, page.path).toBeGreaterThanOrEqual(3);
      expect(page.prompts.length, page.path).toBeGreaterThanOrEqual(4);
      expect(page.prompts.length, page.path).toBeLessThanOrEqual(5);
      expect(JSON.stringify(page), page.path).not.toMatch(CYRILLIC);
      expect(JSON.stringify(page), page.path).not.toMatch(COMPETITOR);
      for (const related of page.related) expect(landingPage(related, "en"), related).toBeDefined();
    }
    expect(landingPage("/ai-ide", "en")?.h1).toBe("Cloud IDE with an AI agent for fullstack development and vibe coding");
    expect(landingPage("/ai-ide")?.h1).toContain("Облачная IDE");
  });

  it("английские подписи посадочных страниц переведены в словаре", () => {
    const keys = Object.keys(ru).filter(key => key.startsWith("landingPage."));
    expect(keys.length).toBeGreaterThan(10);
    for (const key of keys) expect(en[key as keyof typeof en], key).toBeTruthy();
  });
});
