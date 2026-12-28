/**
 * Перелинковка статей блога с посадочными страницами: под каждой статьёй — ссылки на
 * страницы направлений, близкие к теме материала. Адреса берутся из `LANDING_PAGES`,
 * поэтому ссылка не может вести на несуществующую страницу.
 */
import type { Locale } from "../../lib/i18n/locale";
import { LANDING_PAGES, landingPage } from "../landing-pages/landing-pages";

/** Посадочные страницы к статье: slug статьи → адреса страниц. */
const POST_LANDINGS: Record<string, string[]> = {
  "companies-and-departments": ["/sozdat-crm", "/sozdat-veb-prilozhenie", "/ai-ide", "/sajt-dlya-proizvodstva"],
  "live-editor": ["/sozdat-veb-prilozhenie", "/ai-ide", "/sajt-dlya-salona-krasoty", "/landing-ai"],
  "collaboration": ["/sozdat-veb-prilozhenie", "/sozdat-crm", "/ai-ide", "/sajt-dlya-proizvodstva"],
  "what-you-can-build": ["/sozdat-veb-prilozhenie", "/sozdat-crm", "/sozdat-igru", "/sozdat-sajt-besplatno", "/landing-ai", "/sajt-dlya-salona-krasoty", "/sajt-dlya-uslug", "/sajt-dostavki-edy", "/sajt-dlya-proizvodstva", "/ai-ide"],
  "publish-and-domain": ["/sozdat-veb-prilozhenie", "/sozdat-sajt-besplatno", "/sajt-dlya-salona-krasoty", "/landing-ai"],
  "draft-and-approval": ["/sozdat-veb-prilozhenie", "/sozdat-crm", "/sajt-dlya-uslug", "/sajt-dlya-salona-krasoty", "/vibe-coding"],
  "connectors": ["/sozdat-veb-prilozhenie", "/sozdat-crm", "/internet-magazin-ai", "/sajt-dostavki-edy", "/ai-ide"],
  "plans-and-limits": ["/sozdat-veb-prilozhenie", "/sozdat-crm", "/sozdat-igru", "/sozdat-sajt-besplatno", "/landing-ai", "/internet-magazin-ai"],
  "browser-check": ["/sozdat-veb-prilozhenie", "/sozdat-igru", "/sajt-dlya-uslug", "/landing-ai", "/vibe-coding"],
  "database-and-secrets": ["/sozdat-veb-prilozhenie", "/sozdat-crm", "/internet-magazin-ai", "/sajt-dostavki-edy", "/sajt-dlya-proizvodstva", "/ai-ide"],
};

/** Короткие подписи для английской версии блога: сами посадочные страницы только на русском. */
const EN_LABELS: Record<string, string> = {
  "/sozdat-sajt-besplatno": "Create a website for free",
  "/landing-ai": "Create a landing page with AI",
  "/internet-magazin-ai": "Create an online store with AI",
  "/sajt-dlya-salona-krasoty": "Beauty salon website",
  "/sajt-dlya-uslug": "Home services website",
  "/sajt-dostavki-edy": "Food delivery website",
  "/sajt-dlya-proizvodstva": "Custom manufacturing website",
  "/ai-ide": "Cloud IDE with an AI agent",
  "/vibe-coding": "Vibe coding in Russian",
  "/sozdat-veb-prilozhenie": "Create a web application",
  "/sozdat-crm": "Create a CRM",
  "/sozdat-igru": "Create a browser game",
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
