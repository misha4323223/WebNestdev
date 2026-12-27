import { describe, expect, it } from "vitest";
import { buildPublicPages } from "./routes";
import { renderSitemap } from "./sitemap";

describe("sitemap", () => {
  it("включает посадочные страницы и не включает вход и регистрацию", () => {
    const xml = renderSitemap(buildPublicPages());
    for (const path of ["/", "/showcase", "/sozdat-sajt-besplatno", "/landing-ai", "/internet-magazin-ai", "/sajt-dlya-salona-krasoty", "/sajt-dlya-uslug", "/sajt-dostavki-edy", "/sajt-dlya-proizvodstva", "/ai-ide", "/vibe-coding"]) {
      expect(xml).toContain("<loc>https://nestdev.ru" + path + "</loc>");
    }
    expect(xml).not.toContain("/login</loc>");
    expect(xml).not.toContain("/register</loc>");
    expect(xml).not.toContain("nestdev.ru/home");
    expect(xml).not.toContain("alternativa");
  });

  it("указывает обложки страниц в image-sitemap", () => {
    const xml = renderSitemap(buildPublicPages());
    expect(xml).toContain('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"');
    const article = renderSitemap(buildPublicPages().filter(page => page.path === "/blog/companies-and-departments"));
    expect(article).toContain("<image:image><image:loc>https://nestdev.ru/blog/companies.webp</image:loc></image:image>");
    expect(article).toContain("<lastmod>2026-12-23</lastmod>");
  });
});
