import { SELLER, SITE } from "../lib/legal";
import type { PublicPage } from "./routes";
import { isoVideoDuration } from "./video-seo";

/**
 * Шапка документа для готового HTML: title, description, canonical, Open Graph и JSON-LD.
 *
 * Одна функция на все публичные страницы. Раньше заголовок и описание ставились в `useEffect`
 * уже после загрузки, поэтому поисковик видел один и тот же документ «NestDev» на всех адресах.
 * Теперь разметка приходит в исходном HTML, а экраны при переходе внутри сайта берут те же
 * значения из карты страниц.
 */
export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Картинка для превью ссылок у страниц без своей обложки: документы, блог, статус. */
const DEFAULT_OG_IMAGE = SITE.url + "/landing/hero.webp";

function metaTags(page: PublicPage): string[] {
  const image = page.image ?? DEFAULT_OG_IMAGE;
  const tags = [
    ...(page.noindex ? [`<meta name="robots" content="noindex, follow"/>`] : []),
    `<meta name="description" content="${escapeHtml(page.description)}"/>`,
    `<link rel="canonical" href="${escapeHtml(page.canonical)}"/>`,
    `<meta property="og:site_name" content="${escapeHtml(SITE.name)}"/>`,
    `<meta property="og:locale" content="ru_RU"/>`,
    `<meta property="og:type" content="${page.type}"/>`,
    `<meta property="og:title" content="${escapeHtml(page.title)}"/>`,
    `<meta property="og:description" content="${escapeHtml(page.description)}"/>`,
    `<meta property="og:url" content="${escapeHtml(page.canonical)}"/>`,
    `<meta property="og:image" content="${escapeHtml(image)}"/>`,
    ...(page.article?.published ? [`<meta property="article:published_time" content="${escapeHtml(page.article.published)}"/>`] : []),
    ...(page.article?.published && page.lastmod ? [`<meta property="article:modified_time" content="${escapeHtml(page.lastmod)}"/>`] : []),
    `<meta name="twitter:card" content="summary_large_image"/>`,
    `<meta name="twitter:title" content="${escapeHtml(page.title)}"/>`,
    `<meta name="twitter:description" content="${escapeHtml(page.description)}"/>`,
    ...(page.video
      ? [
          `<meta property="og:video" content="${escapeHtml(page.video.contentUrl)}"/>`,
          `<meta property="og:video:type" content="video/mp4"/>`,
          `<meta property="og:video:width" content="${page.video.width}"/>`,
          `<meta property="og:video:height" content="${page.video.height}"/>`,
        ]
      : []),
  ];
  return tags;
}

/** Организация и сайт одни на весь домен: их читают и поисковики, и превью ссылок. */
function siteGraph(): Record<string, unknown>[] {
  const organization = {
    "@type": "Organization",
    "@id": SITE.url + "/#organization",
    name: SITE.name,
    url: SITE.url,
    logo: SITE.url + "/brand/nestdev-icon-180.png",
    email: SELLER.email,
    telephone: SELLER.phoneHref,
    description: "Российская платформа, где ИИ-агент создаёт сайты, веб-приложения и игры по описанию на русском языке: предпросмотр, совместная работа и публикация.",
    knowsAbout: [
      "создание сайтов с ИИ",
      "вайб-кодинг",
      "веб-приложения",
      "интернет-магазины",
      "публикация сайтов и домены",
      "совместная работа над проектом",
    ],
    contactPoint: [{
      "@type": "ContactPoint",
      contactType: "customer support",
      email: SELLER.email,
      telephone: SELLER.phoneHref,
      availableLanguage: ["ru"],
    }],
  };
  const website = {
    "@type": "WebSite",
    "@id": SITE.url + "/#website",
    name: SITE.name,
    url: SITE.url,
    inLanguage: "ru-RU",
    description: "NestDev — российский ИИ-конструктор сайтов и лендингов без кода: ИИ-агент создаёт сайты, интернет-магазины, веб-приложения и игры по описанию на русском языке.",
    publisher: { "@id": organization["@id"] },
  };
  return [organization, website];
}

function pageGraph(page: PublicPage): Record<string, unknown>[] {
  const graph = siteGraph();
  if (page.article) {
    graph.push({
      "@type": "Article",
      "@id": page.canonical + "#article",
      headline: page.article.headline ?? page.title,
      description: page.description,
      url: page.canonical,
      mainEntityOfPage: { "@id": page.canonical },
      inLanguage: "ru-RU",
      image: [page.image ?? DEFAULT_OG_IMAGE],
      ...(page.article.published ? { datePublished: page.article.published } : {}),
      ...(page.lastmod ? { dateModified: page.lastmod } : {}),
      ...(page.article.section ? { articleSection: page.article.section } : {}),
      author: { "@id": SITE.url + "/#organization" },
      publisher: { "@id": SITE.url + "/#organization" },
      ...(page.video ? { video: { "@id": page.canonical + "#video" } } : {}),
    });
  }
  if (page.video) {
    // Требуемые поля Google: name, thumbnailUrl, uploadDate и contentUrl (или embedUrl).
    graph.push({
      "@type": "VideoObject",
      "@id": page.canonical + "#video",
      name: page.video.name,
      description: page.video.description,
      thumbnailUrl: [page.video.thumbnailUrl],
      uploadDate: page.video.uploadDate,
      duration: isoVideoDuration(page.video.durationSeconds),
      contentUrl: page.video.contentUrl,
      inLanguage: "ru-RU",
      isPartOf: { "@id": page.canonical + "#article" },
      publisher: { "@id": SITE.url + "/#organization" },
    });
  }
  if (page.software) {
    graph.push({
      "@type": "SoftwareApplication",
      "@id": page.canonical + "#app",
      name: page.software.name,
      applicationCategory: page.software.category,
      operatingSystem: "Web",
      url: page.canonical,
      description: page.description,
      inLanguage: "ru-RU",
      offers: { "@type": "Offer", price: "0", priceCurrency: "RUB" },
      publisher: { "@id": SITE.url + "/#organization" },
    });
  }
  if (page.itemList && page.itemList.length > 0) {
    graph.push({
      "@type": "ItemList",
      "@id": page.canonical + "#projects",
      name: page.title,
      numberOfItems: page.itemList.length,
      itemListElement: page.itemList.map((item, index) => ({
        "@type": "ListItem",
        position: index + 1,
        name: item.name,
        url: item.url,
      })),
    });
  }
  if (page.faq && page.faq.length > 0) {
    graph.push({
      "@type": "FAQPage",
      "@id": page.canonical + "#faq",
      mainEntity: page.faq.map(item => ({
        "@type": "Question",
        name: item.question,
        acceptedAnswer: { "@type": "Answer", text: item.answer },
      })),
    });
  }
  if (page.breadcrumb && page.breadcrumb.length > 1) {
    graph.push({
      "@type": "BreadcrumbList",
      itemListElement: page.breadcrumb.map((item, index) => ({
        "@type": "ListItem",
        position: index + 1,
        name: item.name,
        item: SITE.url + item.path,
      })),
    });
  }
  return graph;
}

function jsonLd(graph: Record<string, unknown>[]): string {
  // `</` внутри данных закрыл бы тег раньше времени — экранируем как `<\/`.
  const payload = JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replaceAll("</", "<\\/");
  return `<script type="application/ld+json">${payload}</script>`;
}

export function renderHead(page: PublicPage): string {
  const lines = [
    `<title>${escapeHtml(page.title)}</title>`,
    ...metaTags(page),
    jsonLd(pageGraph(page)),
  ];
  return lines.map(line => "    " + line).join("\n");
}

/** У страницы 404 нет canonical и нет смысла в индексации: только название и запрет обхода. */
export function renderNotFoundHead(): string {
  return [
    `    <title>Страница не найдена — ${escapeHtml(SITE.name)}</title>`,
    `    <meta name="robots" content="noindex, follow"/>`,
    "    " + jsonLd(siteGraph()),
  ].join("\n");
}
