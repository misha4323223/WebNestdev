/**
 * Перелинковка статей блога с посадочными страницами: под каждой статьёй — ссылки на
 * страницы направлений, близкие к теме материала. Адреса берутся из `LANDING_PAGES`,
 * поэтому ссылка не может вести на несуществующую страницу.
 */
import type { Locale } from "../../lib/i18n/locale";
import { landingPage } from "../landing-pages/landing-pages";

/** Посадочные страницы к статье: slug статьи → адреса страниц. */
const POST_LANDINGS: Record<string, string[]> = {
  "companies-and-departments": ["/ai-ide", "/vibe-coding", "/sozdat-sajt-besplatno"],
  "live-editor": ["/ai-ide", "/sozdat-sajt-besplatno", "/vibe-coding"],
  "collaboration": ["/ai-ide", "/vibe-coding", "/sozdat-sajt-besplatno"],
  "what-you-can-build": ["/sozdat-sajt-besplatno", "/ai-ide", "/vibe-coding"],
  "publish-and-domain": ["/sozdat-sajt-besplatno", "/landing-ai", "/ai-ide"],
  "draft-and-approval": ["/vibe-coding", "/ai-ide", "/sozdat-sajt-besplatno"],
  "connectors": ["/ai-ide", "/internet-magazin-ai", "/vibe-coding"],
  "plans-and-limits": ["/sozdat-sajt-besplatno", "/landing-ai", "/ai-ide"],
  "browser-check": ["/vibe-coding", "/ai-ide", "/sozdat-sajt-besplatno"],
  "database-and-secrets": ["/internet-magazin-ai", "/ai-ide", "/sozdat-sajt-besplatno"],
};

/** Короткие подписи для английской версии блога: сами посадочные страницы только на русском. */
const EN_LABELS: Record<string, string> = {
  "/sozdat-sajt-besplatno": "Create a website for free",
  "/landing-ai": "Landing page generator",
  "/internet-magazin-ai": "Online store with AI",
  "/ai-ide": "Cloud IDE with AI",
  "/vibe-coding": "Vibe coding in Russian",
};

export type BlogLandingLink = { href: string; label: string };

/** Ссылки на посадочные страницы для статьи; неизвестная статья получает пустой список. */
export function blogLandingLinks(slug: string, locale: Locale): BlogLandingLink[] {
  return (POST_LANDINGS[slug] ?? []).flatMap(href => {
    const page = landingPage(href);
    if (!page) return [];
    const label = locale === "en" ? EN_LABELS[href] : page.crumb;
    return label ? [{ href, label }] : [];
  });
}
