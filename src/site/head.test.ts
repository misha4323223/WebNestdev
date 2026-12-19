import { describe, expect, it } from "vitest";
import { renderHead } from "./head";
import { buildPublicPages } from "./routes";

function graphOf(html: string): Record<string, unknown>[] {
  const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  if (!match) throw new Error("в шапке нет JSON-LD");
  const parsed = JSON.parse(match[1]!) as { "@graph": Record<string, unknown>[] };
  return parsed["@graph"];
}

describe("JSON-LD посадочных страниц", () => {
  it("содержит SoftwareApplication и FAQPage с теми же вопросами, что на странице", () => {
    const page = buildPublicPages().find(item => item.path === "/ai-ide");
    expect(page).toBeDefined();
    const graph = graphOf(renderHead(page!));
    const app = graph.find(item => item["@type"] === "SoftwareApplication");
    const faq = graph.find(item => item["@type"] === "FAQPage");
    expect(app).toMatchObject({ name: "NestDev", applicationCategory: "DeveloperApplication", url: page!.canonical });
    expect(app?.offers).toMatchObject({ price: "0", priceCurrency: "RUB" });

    const entities = (faq?.mainEntity ?? []) as { name: string; acceptedAnswer: { text: string } }[];
    expect(entities.length).toBeGreaterThanOrEqual(3);
    expect(entities.map(item => ({ question: item.name, answer: item.acceptedAnswer.text }))).toEqual(page!.faq);
  });
});

describe("запрет индексации служебных страниц", () => {
  it("ставит noindex на вход и регистрацию и не ставит его на публичные страницы", () => {
    for (const path of ["/login", "/register"]) {
      const page = buildPublicPages().find(item => item.path === path);
      expect(page).toBeDefined();
      expect(renderHead(page!)).toContain('<meta name="robots" content="noindex, follow"/>');
    }
    for (const path of ["/", "/showcase", "/ai-ide"]) {
      const page = buildPublicPages().find(item => item.path === path);
      expect(page).toBeDefined();
      expect(renderHead(page!)).not.toContain('name="robots"');
    }
  });
});

describe("JSON-LD витрины", () => {
  it("содержит ItemList с теми же примерами, что и карточки страницы", () => {
    const page = buildPublicPages().find(item => item.path === "/showcase");
    expect(page).toBeDefined();
    const graph = graphOf(renderHead(page!));
    const list = graph.find(item => item["@type"] === "ItemList");
    expect(list?.numberOfItems).toBe(page!.itemList?.length);
    const entities = (list?.itemListElement ?? []) as { name: string; url: string }[];
    expect(entities.map(item => ({ name: item.name, url: item.url }))).toEqual(page!.itemList);
  });
});
