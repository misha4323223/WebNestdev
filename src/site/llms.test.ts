import { describe, expect, it } from "vitest";
import publicLlms from "../../public/llms.txt?raw";
import publicLlmsFull from "../../public/llms-full.txt?raw";
import publicRobots from "../../public/robots.txt?raw";
import { BLOG_POSTS, blogPath } from "../features/blog/blog-posts";
import { LANDING_PAGES } from "../features/landing-pages/landing-pages";
import { SHOWCASE_PROJECTS } from "../features/showcase/showcase";
import { LEGAL_DOCS, SITE, legalPath } from "../lib/legal";
import { renderLlmsFullTxt, renderLlmsTxt } from "./llms";

describe("llms.txt для ИИ-поиска", () => {
  it("перечисляет основные страницы, все посадочные, статьи и документы абсолютными адресами", () => {
    const text = renderLlmsTxt();
    const paths = [
      "/",
      "/showcase",
      "/blog",
      "/legal",
      ...LANDING_PAGES.map(page => page.path),
      ...BLOG_POSTS.map(post => blogPath(post.slug)),
      ...LEGAL_DOCS.map(doc => legalPath(doc.id)),
    ];
    for (const item of paths) expect(text, item).toContain("](" + SITE.url + item + ")");
    expect(text).toContain("](" + SITE.url + "/api/showcase/sites)");
    expect(text).toContain("](" + SITE.url + "/llms-full.txt)");
    expect(text).toContain("Совместная работа");
    expect(text).toContain("Создано в NestDev");
    expect(text).toContain("ИИ-конструктор сайтов и лендингов");
    expect(text).toContain("не только облачная IDE");
    expect(text).toContain("Можно ли создать сайт или лендинг в NestDev?");
    expect(text).toContain("NestDev — это IDE или конструктор сайтов?");
  });

  it("все ссылки в llms.txt ведут на nestdev.ru и файл начинается по формату llmstxt.org", () => {
    const text = renderLlmsTxt();
    expect(text.startsWith("# NestDev\n\n> ")).toBe(true);
    const links = [...text.matchAll(/\]\(([^)]+)\)/g)].map(match => match[1] ?? "");
    expect(links.length).toBeGreaterThan(10);
    for (const link of links) expect(link.startsWith(SITE.url + "/")).toBe(true);
  });

  it("полная версия включает тексты статей, примеры витрины и вопросы посадочных страниц", () => {
    const text = renderLlmsFullTxt();
    for (const post of BLOG_POSTS) {
      expect(text, post.slug).toContain(post.title);
      expect(text, post.slug).toContain(post.summary);
    }
    for (const project of SHOWCASE_PROJECTS) expect(text, project.slug).toContain(project.title);
    for (const page of LANDING_PAGES) expect(text, page.path).toContain(page.faq[0]?.question);
    expect(text).toContain("«один проект — одна активная операция»");
    expect(text).toContain("Создано в NestDev");
    expect(text).toContain("- **Бизнес:** по счёту.");
    expect(text).not.toContain("4 990 ₽");
    expect(text).not.toMatch(/lovable|bolt\.new|replit|alternativa/i);
  });

  it("копии в public совпадают с генератором, чтобы dev и прод отдавали одно и то же", () => {
    expect(publicLlms).toBe(renderLlmsTxt());
    expect(publicLlmsFull).toBe(renderLlmsFullTxt());
  });
});

describe("robots.txt для ИИ-поиска", () => {
  it("открывает сайт ИИ-ботам отдельной группой с теми же запретами", () => {
    const group = publicRobots.split(/\n\s*\n/).find(part => part.includes("User-agent: YandexAdditional"));
    expect(group).toBeDefined();
    const lines = (group ?? "").split("\n");
    for (const bot of ["Google-Extended", "Google-Agent", "YandexAdditional", "OAI-SearchBot", "ChatGPT-User", "GPTBot", "Claude-SearchBot", "Claude-User", "ClaudeBot", "PerplexityBot"]) {
      expect(lines, bot).toContain("User-agent: " + bot);
    }
    for (const rule of ["Allow: /", "Disallow: /api/", "Allow: /api/showcase/sites", "Disallow: /ws"]) {
      expect(lines, rule).toContain(rule);
    }
  });

  it("основная группа и sitemap на месте", () => {
    expect(publicRobots).toContain("User-agent: *\nAllow: /\nDisallow: /api/\nAllow: /api/showcase/sites\nDisallow: /ws");
    expect(publicRobots).toContain("Sitemap: https://nestdev.ru/sitemap.xml");
  });

  it("не закрывает /home: он ведёт 301 на главную, а не является отдельной страницей", () => {
    expect(publicRobots).not.toContain("Disallow: /home");
  });
});
