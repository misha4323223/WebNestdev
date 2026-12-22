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
    expect(xml).not.toContain("alternativa");
  });
});
