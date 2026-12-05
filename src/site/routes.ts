import { BLOG_POSTS, blogPath } from "../features/blog/blog-posts";
import { LEGAL_DOCS, SITE, legalPath } from "../lib/legal";
import { ruDateToIso } from "./ru-date";

/**
 * Карта публичных страниц сайта: адрес, заголовок, описание, canonical и дата.
 *
 * Это единственный источник истины для шапки документа, sitemap и URL-политики сервера.
 * Данные не дублируются списком: статьи берутся из `BLOG_POSTS`, документы — из `LEGAL_DOCS`,
 * и новая статья попадает в sitemap и в готовый HTML без правки второго места.
 *
 * Главная (`/`) здесь отсутствует намеренно: пока это экран входа внутри панели, её шапка
 * живёт в `index.html`. Когда появится лендинг, он станет первой записью этой карты.
 */
export type PublicPage = {
  path: string;
  title: string;
  description: string;
  canonical: string;
  type: "website" | "article";
  /** ISO-дата изменения: `lastmod` в sitemap и `dateModified` в JSON-LD. */
  lastmod?: string;
  /** Абсолютный адрес картинки для `og:image`. */
  image?: string;
  /** Путь от раздела к странице для `BreadcrumbList`. */
  breadcrumb?: { name: string; path: string }[];
  article?: { published?: string; section?: string };
};

const BLOG_DESCRIPTION = "Материалы о платформе NestDev: что на ней собирается, как выходит публикация, какие лимиты у тарифов и что агент проверяет перед сдачей.";
const LEGAL_DESCRIPTION = "Правила и документы NestDev: договор, правила использования, обработка данных, оплата и возврат. Документы открываются без входа и доступны по прямой ссылке.";

const BLOG_HUB: PublicPage = {
  path: "/blog",
  title: "Блог — " + SITE.name,
  description: BLOG_DESCRIPTION,
  canonical: SITE.url + "/blog",
  type: "website",
};

const LEGAL_HUB: PublicPage = {
  path: "/legal",
  title: "Документы — " + SITE.name,
  description: LEGAL_DESCRIPTION,
  canonical: SITE.url + "/legal",
  type: "website",
};

let cached: PublicPage[] | null = null;

export function buildPublicPages(): PublicPage[] {
  if (cached) return cached;
  cached = [
    BLOG_HUB,
    ...BLOG_POSTS.map((post): PublicPage => {
      const path = blogPath(post.slug);
      const published = ruDateToIso(post.date) ?? undefined;
      return {
        path,
        title: post.title + " — " + SITE.name,
        description: post.summary,
        canonical: SITE.url + path,
        type: "article",
        lastmod: published,
        image: SITE.url + post.cover,
        breadcrumb: [{ name: "Блог", path: "/blog" }, { name: post.title, path }],
        article: { published, section: post.tag },
      };
    }),
    LEGAL_HUB,
    ...LEGAL_DOCS.map((doc): PublicPage => {
      const path = legalPath(doc.id);
      return {
        path,
        title: doc.title + " — " + SITE.name,
        description: doc.summary,
        canonical: SITE.url + path,
        type: "website",
        lastmod: ruDateToIso(doc.updated ?? SITE.updated) ?? undefined,
        breadcrumb: [{ name: "Документы", path: "/legal" }, { name: doc.title, path }],
      };
    }),
  ];
  return cached;
}

/**
 * Страница по адресу из браузера. Косая черта на конце не различает адреса: `/blog/` — это
 * тот же документ, что `/blog` (сервер всё равно отвечает на него 301, но клиентские переходы
 * внутри раздела не должны зависеть от этого).
 */
export function pageMeta(pathname: string): PublicPage | undefined {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return buildPublicPages().find(page => page.path === path);
}
