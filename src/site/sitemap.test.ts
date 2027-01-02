import { describe, expect, it } from "vitest";
import { buildPublicPages } from "./routes";
import { renderSitemap } from "./sitemap";

describe("sitemap", () => {
  it("включает посадочные страницы и не включает вход и регистрацию", () => {
    const xml = renderSitemap(buildPublicPages());
    for (const path of ["/", "/showcase", "/sozdat-sajt-besplatno", "/landing-ai", "/internet-magazin-ai", "/sajt-dlya-salona-krasoty", "/sajt-dlya-fotostudii", "/sajt-vizitka", "/sajt-dlya-kompanii", "/sajt-dlya-uslug", "/sajt-dostavki-edy", "/sajt-dlya-proizvodstva", "/ai-ide", "/vibe-coding"]) {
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
    expect(article).toContain("<lastmod>2026-12-29</lastmod>");
  });

  it("указывает ролик статьи в video-sitemap с обложкой, файлом, длительностью и датой", () => {
    const xml = renderSitemap(buildPublicPages());
    expect(xml).toContain('xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"');
    const article = renderSitemap(buildPublicPages().filter(page => page.path === "/blog/live-editor"));
    expect(article).toContain("<video:video><video:thumbnail_loc>https://nestdev.ru/blog/live-editor-video.webp</video:thumbnail_loc>");
    expect(article).toContain("<video:content_loc>https://nestdev.ru/blog/live-editor.mp4</video:content_loc>");
    expect(article).toContain("<video:duration>29</video:duration>");
    expect(article).toContain("<video:publication_date>2026-12-23</video:publication_date>");
    const plain = renderSitemap(buildPublicPages().filter(page => page.path === "/blog/companies-and-departments"));
    expect(plain).not.toContain("<video:video>");
  });
});
