import { describe, expect, it } from "vitest";
import { LEGAL_DOCS, SITE } from "../lib/legal";
import { buildPublicPages, pageMeta } from "./routes";
import { blogPosts } from "../features/blog/blog-posts";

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
      expect(page.description.length, page.path).toBeGreaterThanOrEqual(70);
      expect(page.description.length, page.path).toBeLessThanOrEqual(160);
    }
  });

  it("заголовок каждой страницы помещается в выдачу и не слишком короткий", () => {
    for (const page of pages) {
      expect(page.title.length, page.path).toBeGreaterThanOrEqual(20);
      expect(page.title.length, page.path).toBeLessThanOrEqual(60);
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
      expect(article.article?.published).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("документы включены все, включая те, которых не было в старом sitemap", () => {
    expect(pages.some(page => page.path === "/legal/security")).toBe(true);
    expect(pages.some(page => page.path === "/legal/subprocessors")).toBe(true);
    expect(pages.some(page => page.path === "/legal/ai")).toBe(true);
    expect(pages.some(page => page.path === "/legal/publishing")).toBe(true);
    expect(pages.some(page => page.path === "/legal/dpa")).toBe(true);
    expect(pages.some(page => page.path === "/status")).toBe(true);
    expect(pages.filter(page => page.path.startsWith("/legal/")).length).toBe(LEGAL_DOCS.length);
  });

  it("десять посадочных страниц на месте, страницы входа исключены из sitemap", () => {
    const landingPaths = ["/sozdat-sajt-besplatno", "/landing-ai", "/internet-magazin-ai", "/sajt-dlya-salona-krasoty", "/sajt-dlya-fotostudii", "/sajt-vizitka", "/sajt-dlya-kompanii", "/sajt-dlya-uslug", "/sajt-dostavki-edy", "/sajt-dlya-proizvodstva", "/ai-ide", "/vibe-coding"];
    for (const path of landingPaths) {
      const page = pages.find(item => item.path === path);
      expect(page, path).toBeDefined();
      expect(page?.type).toBe("website");
      expect(page?.breadcrumb?.length).toBe(2);
      expect(page?.lastmod).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(page?.image?.startsWith(SITE.url + "/")).toBe(true);
      expect(page?.software).toBeDefined();
      expect(page?.faq?.length).toBeGreaterThanOrEqual(3);
      expect(page?.excludeFromSitemap).toBeUndefined();
    }
    expect(pages.some(page => page.path.includes("alternativa"))).toBe(false);
    expect(pages.find(page => page.path === "/login")?.excludeFromSitemap).toBe(true);
    expect(pages.find(page => page.path === "/register")?.excludeFromSitemap).toBe(true);
    expect(pages.find(page => page.path === "/login")?.noindex).toBe(true);
    expect(pages.find(page => page.path === "/register")?.noindex).toBe(true);
    expect(pages.find(page => page.path === "/")?.noindex).toBeUndefined();
  });

  it("витрина есть в карте, у неё хлебные крошки и список примеров для JSON-LD", () => {
    const page = pages.find(item => item.path === "/showcase");
    expect(page).toBeDefined();
    expect(page?.type).toBe("website");
    expect(page?.breadcrumb?.length).toBe(2);
    expect(page?.lastmod).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(page?.image?.startsWith(SITE.url + "/")).toBe(true);
    expect(page?.description).toContain("Создано в NestDev");
    expect(page?.lastmod).toBe("2027-01-02");
    expect(page?.itemList?.length).toBe(6);
    for (const item of page?.itemList ?? []) {
      expect(item.url.startsWith(SITE.url + "/showcase#")).toBe(true);
    }
    expect(page?.excludeFromSitemap).toBeUndefined();
  });

  it("у статьи о компаниях свой SEO-заголовок и свежая дата в карте", () => {
    const page = pageMeta("/blog/companies-and-departments");
    expect(page?.title).toBe("Компании в NestDev: сотрудники, роли и проекты — NestDev");
    expect(page?.breadcrumb?.[1]?.name).toBe("Компании в NestDev для вашего бизнеса");
    expect(page?.description).toContain("компанию");
    expect(page?.article?.published).toBe("2026-12-23");
    expect(page?.lastmod).toBe("2026-12-29");
    expect(page?.image).toBe(SITE.url + "/blog/companies.webp");
    expect(page?.article?.section).toBe("Компании");
    expect(pageMeta("/blog")?.lastmod).toBe("2026-12-29");
    expect(pageMeta("/")?.lastmod).toBe("2026-12-28");
  });

  it("три новых руководства имеют короткие SEO-заголовки, описания и отдельные canonical URL", () => {
    for (const slug of ["work-with-agent", "server-side-api-functions", "project-files-and-changes"]) {
      const page = pageMeta("/blog/" + slug);
      expect(page, slug).toBeDefined();
      expect(page?.type).toBe("article");
      expect(page?.canonical).toBe(SITE.url + "/blog/" + slug);
      expect(page?.title.length, slug).toBeLessThanOrEqual(60);
      expect(page?.description.length, slug).toBeLessThanOrEqual(160);
      expect(page?.image).toContain("/blog/" + slug + ".webp");
      expect(page?.article?.published).toBe("2026-12-29");
    }
    expect(pageMeta("/blog")?.description).toContain("работа с Агентом");
    expect(pageMeta("/blog")?.description.length).toBeLessThanOrEqual(160);
  });

  it("SEO-метаданные статьи переключаются на английскую локализацию", () => {
    const englishPost = blogPosts("en").find(post => post.slug === "plan-website-structure");
    const page = pageMeta("/blog/plan-website-structure", "en");
    expect(englishPost).toBeDefined();
    expect(page?.title).toBe((englishPost?.seoTitle ?? englishPost?.title) + " — NestDev");
    expect(page?.description).toBe(englishPost?.summary);
    expect(page?.breadcrumb?.[0]?.name).toBe("Blog");
    expect(page?.breadcrumb?.[1]?.name).toBe(englishPost?.title);
    expect(page?.article?.headline).toBe(englishPost?.title);
    expect(pageMeta("/blog/plan-website-structure", "ru")?.title).toContain("Структура сайта компании");
  });
  it("страница тарифов есть в карте, с FAQ и без исключения из sitemap", () => {
    const page = pageMeta("/pricing");
    expect(page?.type).toBe("website");
    expect(page?.title).toContain("Тарифы");
    expect(page?.description.length).toBeLessThanOrEqual(200);
    expect(page?.breadcrumb?.[1]?.path).toBe("/pricing");
    expect(page?.faq?.length).toBeGreaterThanOrEqual(5);
    expect(page?.lastmod).toBe("2026-12-23");
    expect(page?.excludeFromSitemap).toBeUndefined();
    expect(pages.filter(item => item.path === "/pricing").length).toBe(1);
  });

  it("у главной есть FAQ о платформе, а у посадочных — верная категория приложения", () => {
    const home = pageMeta("/");
    expect(home?.faq?.length).toBeGreaterThanOrEqual(5);
    expect(home?.faq?.some(item => item.question.includes("создать сайт или лендинг"))).toBe(true);
    expect(home?.faq?.some(item => item.question.includes("IDE или конструктор сайтов"))).toBe(true);
    expect(pageMeta("/sozdat-sajt-besplatno")?.software?.category).toBe("DesignApplication");
    expect(pageMeta("/ai-ide")?.software?.category).toBe("DeveloperApplication");
  });

  it("pageMeta находит страницу и не зависит от косой черты", () => {
    expect(pageMeta("/blog")?.path).toBe("/blog");
    expect(pageMeta("/blog/")?.path).toBe("/blog");
    expect(pageMeta("/blog/connectors")?.type).toBe("article");
    expect(pageMeta("/ai-ide/")?.path).toBe("/ai-ide");
    expect(pageMeta("/showcase/")?.path).toBe("/showcase");
    expect(pageMeta("/no-such-page")).toBeUndefined();
  });
});
