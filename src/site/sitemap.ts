import type { PublicPage } from "./routes";

/**
 * sitemap.xml из той же карты, что и готовые страницы.
 *
 * Раньше файл правился руками и разошёлся с сайтом: не было `/legal/security`, не было `lastmod`.
 * `changefreq` и `priority` оба поисковика игнорируют, поэтому их здесь нет — только адрес и дата
 * изменения. Дата уточняется при сборке по истории git (`scripts/page-lastmod.mjs`).
 * Обложки страниц идут в карту отдельно (`image:image`), чтобы поиск по картинкам тоже
 * находил материалы.
 */
function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function renderSitemap(pages: PublicPage[]): string {
  const urls = pages
    .filter(page => !page.excludeFromSitemap)
    .map(page => ({ loc: page.canonical, lastmod: page.lastmod, image: page.image }));
  const entries = urls.map(({ loc, lastmod, image }) =>
    "  <url>"
    + "<loc>" + escapeXml(loc) + "</loc>"
    + (lastmod ? "<lastmod>" + lastmod + "</lastmod>" : "")
    + (image ? "<image:image><image:loc>" + escapeXml(image) + "</image:loc></image:image>" : "")
    + "</url>",
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
    ...entries,
    "</urlset>",
    "",
  ].join("\n");
}
