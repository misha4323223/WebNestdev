import { SITE } from "../lib/legal";
import type { PublicPage } from "./routes";

/**
 * sitemap.xml из той же карты, что и готовые страницы.
 *
 * Раньше файл правился руками и разошёлся с сайтом: не было `/legal/security`, не было `lastmod`.
 * `changefreq` и `priority` оба поисковика игнорируют, поэтому их здесь нет — только адрес и дата
 * изменения, взятая из данных статьи или документа.
 */
function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function renderSitemap(pages: PublicPage[]): string {
  const urls = [
    { loc: SITE.url + "/", lastmod: undefined as string | undefined },
    ...pages.map(page => ({ loc: page.canonical, lastmod: page.lastmod })),
  ];
  const entries = urls.map(({ loc, lastmod }) =>
    "  <url><loc>" + escapeXml(loc) + "</loc>" + (lastmod ? "<lastmod>" + lastmod + "</lastmod>" : "") + "</url>",
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries,
    "</urlset>",
    "",
  ].join("\n");
}
