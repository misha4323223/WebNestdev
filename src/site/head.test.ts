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
  it("содержит SoftwareApplication без неподтверждённой цены и FAQPage с вопросами страницы", () => {
    const page = buildPublicPages().find(item => item.path === "/ai-ide");
    expect(page).toBeDefined();
    const graph = graphOf(renderHead(page!));
    const app = graph.find(item => item["@type"] === "SoftwareApplication");
    const faq = graph.find(item => item["@type"] === "FAQPage");
    expect(app).toMatchObject({ name: "NestDev", applicationCategory: "DeveloperApplication", url: page!.canonical });
    expect(app?.offers).toBeUndefined();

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

describe("SEO-шапка всех публичных страниц", () => {
  it("ставит og:image и twitter:card на каждую страницу, даже без своей обложки", () => {
    for (const page of buildPublicPages()) {
      const head = renderHead(page);
      expect(head, page.path).toContain('<meta property="og:image" content="https://nestdev.ru/');
      expect(head, page.path).toContain('<meta name="twitter:card" content="summary_large_image"/>');
    }
  });

  it("у статьи о компаниях SEO-заголовок в title, а видимый заголовок в Article и крошках", () => {
    const page = buildPublicPages().find(item => item.path === "/blog/companies-and-departments");
    expect(page).toBeDefined();
    const head = renderHead(page!);
    expect(head).toContain("<title>Компании в NestDev: сотрудники, роли и проекты — NestDev</title>");
    expect(head).toContain('<meta property="og:title" content="Компании в NestDev: сотрудники, роли и проекты — NestDev"/>');
    const graph = graphOf(head);
    const article = graph.find(item => item["@type"] === "Article");
    expect(article?.headline).toBe("Компании в NestDev для вашего бизнеса");
    expect(article?.image).toEqual(["https://nestdev.ru/blog/companies.webp"]);
    expect(article?.datePublished).toBe("2026-12-23");
    expect(article?.dateModified).toBe("2026-12-29");
    expect(head).toContain('<meta property="article:published_time" content="2026-12-23"/>');
    expect(head).toContain('<meta property="article:modified_time" content="2026-12-29"/>');
    const crumbs = graph.find(item => item["@type"] === "BreadcrumbList");
    expect((crumbs?.itemListElement as { name: string }[]).at(-1)?.name).toBe("Компании в NestDev для вашего бизнеса");
  });
});

describe("VideoObject в статьях с роликом", () => {
  it("ставит VideoObject с обложкой, файлом, длительностью и датой, а у статьи без ролика его нет", () => {
    const page = buildPublicPages().find(item => item.path === "/blog/publish-and-domain");
    expect(page).toBeDefined();
    const head = renderHead(page!);
    const graph = graphOf(head);
    const video = graph.find(item => item["@type"] === "VideoObject");
    expect(video).toMatchObject({
      "@id": "https://nestdev.ru/blog/publish-and-domain#video",
      thumbnailUrl: ["https://nestdev.ru/blog/publish-and-domain-video.webp"],
      uploadDate: page!.lastmod,
      duration: "PT1M19S",
      contentUrl: "https://nestdev.ru/blog/publish-and-domain.mp4",
    });
    expect(String(video?.name).length).toBeGreaterThan(5);
    const article = graph.find(item => item["@type"] === "Article");
    expect(article?.video).toEqual({ "@id": "https://nestdev.ru/blog/publish-and-domain#video" });
    expect(head).toContain('<meta property="og:video" content="https://nestdev.ru/blog/publish-and-domain.mp4"/>');
    expect(head).toContain('<meta property="og:video:type" content="video/mp4"/>');

    const plain = buildPublicPages().find(item => item.path === "/blog/companies-and-departments");
    expect(graphOf(renderHead(plain!)).some(item => item["@type"] === "VideoObject")).toBe(false);
    expect(renderHead(plain!)).not.toContain('property="og:video"');
  });
});

describe("JSON-LD главной", () => {
  it("содержит FAQPage с вопросами о платформе и сайт-конструктор в описании", () => {
    const page = buildPublicPages().find(item => item.path === "/");
    expect(page).toBeDefined();
    const head = renderHead(page!);
    const graph = graphOf(head);
    const faq = graph.find(item => item["@type"] === "FAQPage");
    const entities = (faq?.mainEntity ?? []) as { name: string }[];
    expect(entities.length).toBeGreaterThanOrEqual(5);
    expect(entities.map(item => item.name)).toEqual(page!.faq?.map(item => item.question));
    const website = graph.find(item => item["@type"] === "WebSite");
    expect(website?.description).toContain("ИИ-конструктор сайтов");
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
