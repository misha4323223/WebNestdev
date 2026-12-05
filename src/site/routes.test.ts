import { describe, expect, it } from "vitest";
import { SITE } from "../lib/legal";
import { buildPublicPages, pageMeta } from "./routes";

const pages = buildPublicPages();

describe("карта публичных страниц", () => {
  it("не повторяет адреса и заголовки", () => {
    expect(new Set(pages.map(page => page.path)).size).toBe(pages.length);
    expect(new Set(pages.map(page => page.title)).size).toBe(pages.length);
  });

  it("каждый адрес абсолютный, без косой черты на конце, canonical совпадает с адресом", () => {
    for (const page of pages) {
      expect(page.path.startsWith("/")).toBe(true);
      expect(page.path.length > 1 && page.path.endsWith("/")).toBe(false);
      expect(page.canonical).toBe(SITE.url + page.path);
    }
  });

  it("у каждой страницы есть описание, которое влезает в сниппет", () => {
    for (const page of pages) {
      expect(page.description.length).toBeGreaterThan(40);
      expect(page.description.length).toBeLessThanOrEqual(200);
    }
  });

  it("статьи блога приходят с датой, картинкой и хлебными крошками", () => {
    const articles = pages.filter(page => page.type === "article");
    expect(articles.length).toBeGreaterThan(0);
    for (const article of articles) {
      expect(article.path.startsWith("/blog/")).toBe(true);
      expect(article.lastmod).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(article.image?.startsWith(SITE.url + "/")).toBe(true);
      expect(article.breadcrumb?.length).toBe(2);
      expect(article.article?.published).toBe(article.lastmod);
    }
  });

  it("документы включены все, включая те, которых не было в старом sitemap", () => {
    expect(pages.some(page => page.path === "/legal/security")).toBe(true);
    expect(pages.filter(page => page.path.startsWith("/legal/")).length).toBe(11);
  });

  it("pageMeta находит страницу и не зависит от косой черты", () => {
    expect(pageMeta("/blog")?.path).toBe("/blog");
    expect(pageMeta("/blog/")?.path).toBe("/blog");
    expect(pageMeta("/blog/connectors")?.type).toBe("article");
    expect(pageMeta("/no-such-page")).toBeUndefined();
  });
});
