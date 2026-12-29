import { BLOG_POSTS, blogPath, blogPost, blogSlugFromPath, type BlogVideo } from "../features/blog/blog-posts";
import { getLocale, type Locale } from "../lib/i18n/locale";
import { LANDING_PAGES } from "../features/landing-pages/landing-pages";
import { PRICING_FAQ, PRICING_PATH } from "../features/pricing/pricing-data";
import { SHOWCASE_PATH, SHOWCASE_PROJECTS } from "../features/showcase/showcase";
import { STATUS_PATH } from "../features/status/status";
import { LEGAL_DOCS, SITE, legalPath } from "../lib/legal";
import { HOME_FAQ } from "./home-faq";
import { ruDateToIso } from "./ru-date";
import { parseVideoDuration, type VideoSeo } from "./video-seo";

/**
 * Карта публичных страниц сайта: адрес, заголовок, описание, canonical и дата.
 *
 * Это единственный источник истины для шапки документа, sitemap и URL-политики сервера.
 * Данные не дублируются списком: статьи берутся из `BLOG_POSTS`, документы — из `LEGAL_DOCS`,
 * и новая статья попадает в sitemap и в готовый HTML без правки второго места.
 *
 * Главная (`/`) и страницы входа (`/register`, `/login`) тоже входят в карту: они получают
 * заголовок, описание, canonical, Open Graph, JSON-LD и готовый HTML при пререндере.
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
  article?: { published?: string; section?: string; headline?: string };
  /** Служебная страница (вход, регистрация): в sitemap не попадает. */
  excludeFromSitemap?: boolean;
  /** Страница без индексации: в шапке будет `meta robots noindex, follow`. */
  noindex?: boolean;
  /** Приложение для JSON-LD `SoftwareApplication` на посадочных страницах. */
  software?: { name: string; category: string };
  /** Вопросы и ответы: тот же массив выводится на странице и в `FAQPage`. */
  faq?: { question: string; answer: string }[];
  /** Список карточек страницы (витрина примеров): выводится в JSON-LD `ItemList`. */
  itemList?: { name: string; url: string }[];
  /** Ролик в статье: JSON-LD `VideoObject`, `video:video` в sitemap и `og:video`. */
  video?: VideoSeo;
};

/** Размеры роликов блога: все четыре записи 1920×1080. */
const BLOG_VIDEO_WIDTH = 1920;
const BLOG_VIDEO_HEIGHT = 1080;

/** Первый ролик статьи в абсолютных адресах для поисковой разметки. */
function blogPostVideo(post: (typeof BLOG_POSTS)[number], uploadDate?: string): VideoSeo | undefined {
  const video = post.blocks.find((block): block is { video: BlogVideo } => "video" in block)?.video;
  if (!video) return undefined;
  const seconds = parseVideoDuration(video.duration);
  if (!seconds) return undefined;
  return {
    name: video.label,
    description: video.caption,
    thumbnailUrl: SITE.url + video.poster,
    contentUrl: SITE.url + video.src,
    uploadDate: uploadDate ?? "",
    durationSeconds: seconds,
    width: BLOG_VIDEO_WIDTH,
    height: BLOG_VIDEO_HEIGHT,
  };
}

const HOME_PAGE: PublicPage = {
  path: "/",
  title: "NestDev — конструктор сайтов и веб-приложений с ИИ",
  description: "Создавайте сайты, интернет-магазины, веб-приложения и игры по описанию. Агент напишет код, покажет результат в предпросмотре и поможет опубликовать проект.",
  canonical: SITE.url + "/",
  type: "website",
  lastmod: "2026-12-28",
  image: SITE.url + "/landing/hero.webp",
  faq: HOME_FAQ,
};

const PRICING_PAGE: PublicPage = {
  path: PRICING_PATH,
  title: "Тарифы NestDev — цены на ИИ-конструктор сайтов и приложений",
  description: "Тарифы NestDev: бесплатный «Старт», «Плюс», командный «Премиум» и «Бизнес» по счёту. Сравнение лимитов, кредитов и возможностей.",
  canonical: SITE.url + PRICING_PATH,
  type: "website",
  lastmod: "2026-12-23",
  image: SITE.url + "/landing/hero.webp",
  breadcrumb: [{ name: "Главная", path: "/" }, { name: "Тарифы", path: PRICING_PATH }],
  faq: PRICING_FAQ,
};

const SHOWCASE_PAGE: PublicPage = {
  path: SHOWCASE_PATH,
  title: "Витрина NestDev — примеры сайтов и приложений с ИИ",
  description: "Примеры сайтов, магазинов, приложений и игр, созданных с ИИ-агентом NestDev, и проекты пользователей в разделе «Создано в NestDev».",
  canonical: SITE.url + SHOWCASE_PATH,
  type: "website",
  lastmod: "2026-12-26",
  image: SITE.url + "/landing/card-sites.webp",
  breadcrumb: [{ name: "Главная", path: "/" }, { name: "Витрина", path: SHOWCASE_PATH }],
  itemList: SHOWCASE_PROJECTS.map(project => ({ name: project.title, url: SITE.url + SHOWCASE_PATH + "#" + project.slug })),
};

const REGISTER_PAGE: PublicPage = {
  path: "/register",
  title: "Создать аккаунт NestDev — создать сайт за 5 минут с ИИ",
  description: "Создайте аккаунт NestDev бесплатно: опишите идею, а ИИ-агент соберёт сайт, веб-приложение или игру. Конструктор без кода, предпросмотр и публикация.",
  canonical: SITE.url + "/register",
  type: "website",
  lastmod: "2026-12-16",
  excludeFromSitemap: true,
  noindex: true,
  breadcrumb: [{ name: "Главная", path: "/" }, { name: "Регистрация", path: "/register" }],
};

const LOGIN_PAGE: PublicPage = {
  path: "/login",
  title: "Вход в NestDev — продолжить создание сайта с ИИ",
  description: "Войдите в аккаунт NestDev через Яндекс ID, VK ID или почту, чтобы продолжить работу над сайтом, приложением или игрой с ИИ-агентом.",
  canonical: SITE.url + "/login",
  type: "website",
  lastmod: "2026-12-16",
  excludeFromSitemap: true,
  noindex: true,
  breadcrumb: [{ name: "Главная", path: "/" }, { name: "Вход", path: "/login" }],
};

const BLOG_DESCRIPTION = "Практические материалы NestDev: работа с Агентом, создание сайтов и приложений, серверная часть и API, файлы и история изменений, команды, публикация, тарифы и безопасность данных.";
const BLOG_LASTMOD = BLOG_POSTS
  .map(post => ruDateToIso(post.updated ?? post.date))
  .filter((date): date is string => Boolean(date))
  .reduce((latest, date) => (date > latest ? date : latest), "2026-12-20");
const LEGAL_DESCRIPTION = "Правила и документы NestDev: договор, правила использования, обработка данных, оплата и возврат. Документы открываются без входа и доступны по прямой ссылке.";

const BLOG_HUB: PublicPage = {
  path: "/blog",
  title: "Блог о создании сайтов и приложений с ИИ — " + SITE.name,
  description: BLOG_DESCRIPTION,
  canonical: SITE.url + "/blog",
  type: "website",
  lastmod: BLOG_LASTMOD,
};

const STATUS_PAGE: PublicPage = {
  path: STATUS_PATH,
  title: "Статус сервиса — доступность панели и API — " + SITE.name,
  description: "Статус NestDev: доступность панели, API, хранилища и песочницы, время ответа и история проверок за 24 часа. Проверка каждые 30 секунд.",
  canonical: SITE.url + STATUS_PATH,
  type: "website",
  lastmod: "2026-12-26",
  breadcrumb: [{ name: "Главная", path: "/" }, { name: "Статус сервиса", path: STATUS_PATH }],
};

const LEGAL_HUB: PublicPage = {
  path: "/legal",
  title: "Документы и правила сервиса — " + SITE.name,
  description: LEGAL_DESCRIPTION,
  canonical: SITE.url + "/legal",
  type: "website",
  lastmod: "2026-12-22",
};

let cached: PublicPage[] | null = null;

export function buildPublicPages(): PublicPage[] {
  if (cached) return cached;
  cached = [
    HOME_PAGE,
    ...LANDING_PAGES.map((landing): PublicPage => ({
      path: landing.path,
      title: landing.title,
      description: landing.description,
      canonical: SITE.url + landing.path,
      type: "website",
      lastmod: landing.lastmod,
      image: SITE.url + landing.image,
      breadcrumb: [{ name: "Главная", path: "/" }, { name: landing.crumb, path: landing.path }],
      software: {
        name: "NestDev",
        category: landing.audience === "developer" ? "DeveloperApplication" : "DesignApplication",
      },
      faq: landing.faq,
    })),
    PRICING_PAGE,
    SHOWCASE_PAGE,
    REGISTER_PAGE,
    LOGIN_PAGE,
    STATUS_PAGE,
    BLOG_HUB,
    ...BLOG_POSTS.map((post): PublicPage => {
      const path = blogPath(post.slug);
      const published = ruDateToIso(post.date) ?? undefined;
      return {
        path,
        title: (post.seoTitle ?? post.title) + " — " + SITE.name,
        description: post.summary,
        canonical: SITE.url + path,
        type: "article",
        lastmod: post.updated ? ruDateToIso(post.updated) ?? published : published,
        image: SITE.url + post.cover,
        breadcrumb: [{ name: "Блог", path: "/blog" }, { name: post.title, path }],
        article: { published, section: post.tag, headline: post.title },
        video: blogPostVideo(post, published),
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
export function pageMeta(pathname: string, locale: Locale = getLocale()): PublicPage | undefined {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const base = buildPublicPages().find(page => page.path === path);
  const slug = blogSlugFromPath(path);
  if (!base || !slug) return base;

  // Blog routes share a URL between locales. Use the selected article data for metadata.
  const post = blogPost(slug, locale);
  if (!post) return base;
  return {
    ...base,
    title: (post.seoTitle ?? post.title) + " — " + SITE.name,
    description: post.summary,
    breadcrumb: [{ name: locale === "en" ? "Blog" : "Блог", path: "/blog" }, { name: post.title, path }],
    article: { ...base.article, headline: post.title, section: post.tag },
  };
}
