import { useEffect, useRef, useState, type MouseEvent } from "react";
import { ArrowLeft, ArrowUpRight, Play } from "lucide-react";
import { BrandWordmark } from "../../components/BrandWordmark";
import { PublicFooter } from "../../components/PublicFooter";
import { openCookieSettings } from "../legal/CookieConsent";
import { blogPath, blogPost, blogPosts, blogSlugFromPath, type BlogBlock, type BlogPost, type BlogVideo } from "./blog-posts";
import { allLandingLinks, blogLandingLinks, relatedBlogPosts } from "./blog-landing-links";
import { blogDateIso } from "./blog-date";
import { applyDocumentMeta } from "../../site/document-meta";
import { pageMeta } from "../../site/routes";
import { useI18n } from "../../lib/i18n/use-i18n";

/**
 * Информационный раздел: список материалов и страница статьи. Адреса обычные (`/blog`,
 * `/blog/<slug>`), входа не требуют — ссылку на статью можно отправить до регистрации.
 * Переходы внутри раздела идут через pushState, как в юридических документах, чтобы чтение
 * не теряло место прокрутки при возврате к списку.
 */
export function BlogScreen({ path: initialPath }: { path?: string } = {}) {
  const { t, locale } = useI18n();
  // `path` передаёт серверный рендер сборки: в Node нет `window`, а данные страницы те же.
  const [path, setPath] = useState(() => initialPath ?? window.location.pathname);
  const posts = blogPosts(locale);
  const slug = blogSlugFromPath(path);
  const post = slug ? blogPost(slug, locale) : undefined;

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    // Заголовок и описание — из общей карты страниц: те же значения уже стоят в готовом HTML,
    // поэтому поисковик видит их без выполнения скриптов, а переход внутри раздела их меняет.
    const meta = pageMeta(path, locale) ?? pageMeta("/blog", locale);
    if (meta) applyDocumentMeta({ ...meta, locale });
  }, [path, locale]);

  function go(to: string) {
    window.history.pushState({}, "", to);
    setPath(to);
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function linkProps(to: string) {
    return {
      href: to,
      onClick: (event: MouseEvent<HTMLAnchorElement>) => {
        // Ctrl/Cmd-клик и средняя кнопка должны открывать новую вкладку как обычно.
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        go(to);
      },
    };
  }

  return <div className="legal-shell blog-shell">
    <header className="legal-top">
      <a className="legal-brand" {...linkProps(blogPath())} aria-label={t("blog.brandAria")}>
        <BrandWordmark/>
        <span className="legal-brand-sep">/</span>
        <span className="legal-brand-section">{t("blog.brandSection")}</span>
      </a>
      <div className="legal-top-actions">
        <a className="ghost-button legal-back" href="/">
          <ArrowLeft size={13}/> <span>{t("blog.backToApp")}</span>
        </a>
      </div>
    </header>

    <main className="legal-main blog-main">
      {post
        ? <BlogArticle post={post} posts={posts} linkProps={linkProps}/>
        : <BlogHub posts={posts} linkProps={linkProps}/>}
    </main>

    <footer className="legal-footer">
      <PublicFooter onCookieSettings={openCookieSettings}/>
    </footer>
  </div>;
}

function BlogHub({ posts, linkProps }: { posts: BlogPost[]; linkProps: (to: string) => { href: string; onClick: (event: MouseEvent<HTMLAnchorElement>) => void } }) {
  const { t, locale } = useI18n();
  // Новые базовые руководства показываем первыми: сначала работа с Агентом,
  // затем серверная часть и управление файлами проекта. Остальной архив сохраняет порядок.
  const priority = ["work-with-agent", "server-side-api-functions", "project-files-and-changes"];
  const orderedPosts = [...posts].sort((a, b) => {
    const aIndex = priority.indexOf(a.slug);
    const bIndex = priority.indexOf(b.slug);
    if (aIndex < 0 && bIndex < 0) return 0;
    if (aIndex < 0) return 1;
    if (bIndex < 0) return -1;
    return aIndex - bIndex;
  });
  const [featured, ...rest] = orderedPosts;
  const landingLinks = allLandingLinks(locale);

  return <>
    <header className="blog-hero">
      <span className="eyebrow">{t("blog.hub.eyebrow")}</span>
      <h1>{t("blog.hub.title")}</h1>
      <p>{t("blog.hub.lead")}</p>
    </header>

    <a className="blog-featured" {...linkProps(blogPath(featured.slug))}>
      <img className={featured.coverShape === "square" ? "blog-image-natural" : undefined} src={featured.cover} width={featured.coverShape === "square" ? 384 : 1392} height={featured.coverShape === "square" ? 384 : 752} alt="" loading="eager" fetchPriority="high" decoding="async" />
      <div className="blog-featured-body">
        <time className="blog-card-date" dateTime={blogDateIso(featured.date) ?? undefined}>{featured.date}</time>
        <h2>{featured.title}</h2>
        <p>{featured.summary}</p>
        <span className="blog-more">{t("blog.read")} <ArrowUpRight size={12}/></span>
      </div>
    </a>

    <div className="blog-grid">
      {rest.map(item => <a className="blog-card" key={item.slug} {...linkProps(blogPath(item.slug))}>
        <img className={item.coverShape === "square" ? "blog-image-natural" : undefined} src={item.cover} width={item.coverShape === "square" ? 384 : 1392} height={item.coverShape === "square" ? 384 : 752} alt="" loading="lazy" decoding="async" />
        <div className="blog-card-body">
          <time className="blog-card-date" dateTime={blogDateIso(item.date) ?? undefined}>{item.date}</time>
          <h3>{item.title}</h3>
          <p>{item.summary}</p>
          <span className="blog-more">{t("blog.read")} <ArrowUpRight size={12}/></span>
        </div>
      </a>)}
    </div>

    <section className="blog-cta" aria-labelledby="blog-cta-landings-title">
      <h2 id="blog-cta-landings-title">{t("blog.ctaTitle")}</h2>
      <p>{t("blog.ctaLead")}</p>
      <div className="blog-cta-links">
        {landingLinks.map(link => <a key={link.href} href={link.href}>{link.label} <ArrowUpRight size={12}/></a>)}
      </div>
    </section>
  </>;
}

function BlogArticle({ post, posts, linkProps }: {
  post: BlogPost;
  posts: BlogPost[];
  linkProps: (to: string) => { href: string; onClick: (event: MouseEvent<HTMLAnchorElement>) => void };
}) {
  const { t, locale } = useI18n();
  const related = relatedBlogPosts(post.slug, posts);
  const landingLinks = blogLandingLinks(post.slug, locale);

  return <article className="blog-post">
    <nav className="blog-crumbs" aria-label={t("blog.crumbsAria")}>
      <a {...linkProps(blogPath())}>{t("blog.crumbsRoot")}</a>
      <span>/</span>
      <span>{post.tag}</span>
    </nav>

    <header className="blog-post-head">
      <h1>{post.title}</h1>
      <div className="blog-post-meta">
        <time dateTime={blogDateIso(post.date) ?? undefined}>{post.date}</time>
        {post.updated && <span className="blog-post-updated">{locale === "en" ? "Updated: " : "Обновлено: "}<time dateTime={blogDateIso(post.updated) ?? undefined}>{post.updated}</time></span>}
      </div>
    </header>

    <img className={post.coverShape === "square" ? "blog-post-cover blog-image-natural" : "blog-post-cover"} src={post.cover} width={post.coverShape === "square" ? 384 : 1392} height={post.coverShape === "square" ? 384 : 752} alt={post.coverAlt ?? ""} loading="eager" fetchPriority="high" decoding="async" />

    <div className="blog-post-body">
      {post.blocks.map((block, index) => <BlogBlockView key={index} block={block}/>)}
    </div>

    {landingLinks.length > 0 && <section className="blog-cta" aria-labelledby="blog-cta-title">
      <h2 id="blog-cta-title">{t("blog.ctaTitle")}</h2>
      <p>{t("blog.ctaLead")}</p>
      <div className="blog-cta-links">
        {landingLinks.map(link => <a key={link.href} href={link.href}>{link.label} <ArrowUpRight size={12}/></a>)}
      </div>
    </section>}

    <div className="blog-post-foot">
      <a className="blog-back" {...linkProps(blogPath())}><ArrowLeft size={12}/> {t("blog.all")}</a>
    </div>

    <section className="blog-related" aria-labelledby="blog-related-title">
      <h2 id="blog-related-title">{t("blog.related")}</h2>
      <div className="blog-related-grid">
        {related.map(item => <a key={item.slug} className="blog-related-card" {...linkProps(blogPath(item.slug))}>
          <img src={item.cover} width="1392" height="752" alt="" loading="lazy" decoding="async"/>
          <span className="blog-related-body">
            <time className="blog-card-date" dateTime={blogDateIso(item.date) ?? undefined}>{item.date}</time>
            <strong>{item.title}</strong>
            <span className="blog-related-more">{t("blog.read")} <ArrowUpRight size={11}/></span>
          </span>
        </a>)}
      </div>
    </section>
  </article>;
}

function BlogBlockView({ block }: { block: BlogBlock }) {
  if ("video" in block) return <BlogVideoView video={block.video}/>;
  if ("image" in block) return <figure className="blog-inline-image"><img src={block.image} alt={block.alt} width={block.width} height={block.height} loading="lazy" decoding="async"/></figure>;
  if ("h2" in block) return <h2>{block.h2}</h2>;
  if ("list" in block) return <ul>{block.list.map(item => <li key={item}>{item}</li>)}</ul>;
  if ("note" in block) return <p className="blog-note">{block.note}</p>;
  return <p>{block.p}</p>;
}

/** Ролик-демонстрация внутри статьи: обложка с кнопкой запуска, затем обычный плеер. */
function BlogVideoView({ video }: { video: BlogVideo }) {
  const { t } = useI18n();
  const [playing, setPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  function start() {
    const node = videoRef.current;
    if (!node) return;
    setPlaying(true);
    // Если ролик уже доигран, запускаем его с начала.
    if (node.ended || node.currentTime >= node.duration) node.currentTime = 0;
    void node.play().catch(() => setPlaying(false));
  }

  function finish() {
    const node = videoRef.current;
    setPlaying(false);
    if (!node) return;
    node.currentTime = 0;
    node.load();
  }

  return <figure className="blog-video">
    <div className="blog-video-frame">
      <video
        ref={videoRef}
        poster={video.poster}
        preload="metadata"
        playsInline
        controls={playing}
        aria-label={video.label}
        onEnded={finish}
      >
        <source src={video.src} type="video/mp4"/>
      </video>
      {!playing && <button type="button" className="blog-video-cover" onClick={start} aria-label={`${t("blog.watchVideo")}: ${video.label}`}>
        <span className="blog-video-play"><Play size={26} fill="currentColor"/></span>
      </button>}
    </div>
    <figcaption>{video.caption}</figcaption>
  </figure>;
}
