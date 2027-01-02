/**
 * Перелинковка статей блога с посадочными страницами: под каждой статьёй — ссылки на
 * страницы направлений, близкие к теме материала. Адреса берутся из `LANDING_PAGES`,
 * поэтому ссылка не может вести на несуществующую страницу.
 */
import type { Locale } from "../../lib/i18n/locale";
import { LANDING_PAGES, landingPage } from "../landing-pages/landing-pages";

/** Посадочные страницы к статье: slug статьи → адреса страниц. */
const POST_LANDINGS: Record<string, string[]> = {
  "companies-and-departments": ["/sozdat-crm", "/sozdat-veb-prilozhenie", "/sajt-dlya-proizvodstva"],
  "technical-spec-for-web-app": ["/sozdat-veb-prilozhenie", "/sozdat-crm", "/ai-ide"],
  "work-with-agent": ["/sozdat-veb-prilozhenie", "/ai-ide", "/vibe-coding"],
  "server-side-api-functions": ["/sozdat-veb-prilozhenie", "/sozdat-crm", "/internet-magazin-ai"],
  "project-files-and-changes": ["/sozdat-veb-prilozhenie", "/ai-ide", "/vibe-coding"],
  "plan-website-structure": ["/sozdat-sajt-besplatno", "/sajt-vizitka", "/sajt-dlya-uslug", "/sajt-dlya-proizvodstva"],
  "create-company-website-from-scratch": ["/sajt-dlya-kompanii", "/sozdat-sajt-besplatno", "/sajt-dlya-uslug", "/sajt-dlya-proizvodstva"],
  "live-editor": ["/sozdat-veb-prilozhenie", "/ai-ide", "/landing-ai"],
  "collaboration": ["/sozdat-veb-prilozhenie", "/sozdat-crm", "/sajt-dlya-proizvodstva"],
  "what-you-can-build": ["/sozdat-veb-prilozhenie", "/sozdat-crm", "/sozdat-igru", "/sozdat-sajt-besplatno"],
  "publish-and-domain": ["/sozdat-sajt-besplatno", "/sozdat-veb-prilozhenie", "/landing-ai"],
  "draft-and-approval": ["/sozdat-veb-prilozhenie", "/sajt-dlya-uslug", "/sajt-dlya-salona-krasoty", "/sajt-dlya-fotostudii"],
  "connectors": ["/sozdat-veb-prilozhenie", "/sozdat-crm", "/internet-magazin-ai", "/sajt-dostavki-edy"],
  "plans-and-limits": ["/sozdat-sajt-besplatno", "/sozdat-veb-prilozhenie", "/sozdat-crm"],
  "browser-check": ["/sozdat-veb-prilozhenie", "/sozdat-igru", "/vibe-coding"],
  "database-and-secrets": ["/sozdat-veb-prilozhenie", "/sozdat-crm", "/internet-magazin-ai", "/ai-ide"],
};

/** Короткие подписи для английской версии блога: сами посадочные страницы только на русском. */
const EN_LABELS: Record<string, string> = {
  "/sozdat-sajt-besplatno": "Create a website for free",
  "/landing-ai": "Create a landing page with AI",
  "/internet-magazin-ai": "Create an online store with AI",
  "/sajt-dlya-salona-krasoty": "Beauty salon website",
  "/sajt-dlya-fotostudii": "Photo studio website",
  "/sajt-vizitka": "Business card website",
  "/sajt-dlya-kompanii": "Company website",
  "/sajt-dlya-uslug": "Home services website",
  "/sajt-dostavki-edy": "Food delivery website",
  "/sajt-dlya-proizvodstva": "Custom manufacturing website",
  "/ai-ide": "Cloud IDE with an AI agent",
  "/vibe-coding": "Vibe coding",
  "/sozdat-veb-prilozhenie": "Create a web application",
  "/sozdat-crm": "Create a CRM",
  "/sozdat-igru": "Create a browser game",
};

/** Тематические связи между статьями: не показываем один и тот же список под каждой публикацией. */
const POST_RELATED: Record<string, string[]> = {
  "companies-and-departments": ["collaboration", "plans-and-limits"],
  "technical-spec-for-web-app": ["what-you-can-build", "database-and-secrets"],
  "work-with-agent": ["project-files-and-changes", "server-side-api-functions"],
  "server-side-api-functions": ["work-with-agent", "project-files-and-changes"],
  "project-files-and-changes": ["work-with-agent", "server-side-api-functions"],
  "plan-website-structure": ["what-you-can-build", "publish-and-domain"],
  "create-company-website-from-scratch": ["plan-website-structure", "publish-and-domain"],
  "live-editor": ["work-with-agent", "browser-check"],
  "collaboration": ["companies-and-departments", "draft-and-approval"],
  "what-you-can-build": ["browser-check", "database-and-secrets"],
  "publish-and-domain": ["project-files-and-changes", "draft-and-approval"],
  "draft-and-approval": ["publish-and-domain", "collaboration"],
  "connectors": ["database-and-secrets", "what-you-can-build"],
  "plans-and-limits": ["publish-and-domain", "companies-and-departments"],
  "browser-check": ["live-editor", "what-you-can-build"],
  "database-and-secrets": ["server-side-api-functions", "connectors"],
};

export type BlogLandingLink = { href: string; label: string };

function labelFor(href: string, locale: Locale): string {
  const page = landingPage(href);
  if (!page) return "";
  return locale === "en" ? EN_LABELS[href] ?? "" : page.crumb;
}

/** Ссылки на посадочные страницы для статьи; неизвестная статья получает пустой список. */
export function blogLandingLinks(slug: string, locale: Locale): BlogLandingLink[] {
  return (POST_LANDINGS[slug] ?? []).flatMap(href => {
    const label = labelFor(href, locale);
    return label ? [{ href, label }] : [];
  });
}

/** Все посадочные страницы для блока ссылок в списке статей блога. */
export function allLandingLinks(locale: Locale): BlogLandingLink[] {
  return LANDING_PAGES.flatMap(page => {
    const label = labelFor(page.path, locale);
    return label ? [{ href: page.path, label }] : [];
  });
}

/** Две тематически близкие статьи для блока «Читайте также». */
export function relatedBlogPosts<T extends { slug: string }>(slug: string, posts: T[]): T[] {
  const bySlug = new Map(posts.map(post => [post.slug, post] as const));
  return (POST_RELATED[slug] ?? [])
    .map(relatedSlug => bySlug.get(relatedSlug))
    .filter((post): post is T => Boolean(post));
}
