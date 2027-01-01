import { useEffect } from "react";
import { LocaleSwitch } from "../../components/LocaleSwitch";
import { applyLanguage } from "../../lib/preferences";
import { useI18n } from "../../lib/i18n/use-i18n";
import { clearLandingFile, saveLandingKickoff } from "../../lib/landing-kickoff";
import { applyDocumentMeta } from "../../site/document-meta";
import { pageMeta } from "../../site/routes";
import { landingPage, type LandingPageData } from "./landing-pages";
import { TryPromptForm } from "./TryPromptForm";
import "../landing/landing.css";
import "./landing-pages.css";

/**
 * Общий экран посадочных страниц: шапка, первый экран, выгоды, вопросы, смежные ссылки и призыв
 * к действию. Тексты приходят из `landing-pages.ts` (английские — из `landing-pages.en.ts`),
 * поэтому новый адрес не требует нового компонента. Страница пререндерится в готовый HTML
 * и открывается без входа. У нишевых страниц (с блоком `example`) первый экран — сразу пример
 * сайта, без поля промпта и блока «Как это работает».
 */
export function LandingPageScreen({ path: initialPath }: { path?: string } = {}) {
  const { t, locale } = useI18n();
  // `path` передаёт серверный рендер сборки: в Node нет `window`, а данные страницы те же.
  const pathname = typeof initialPath === "string" ? initialPath : window.location.pathname;
  const page = landingPage(pathname, locale);

  useEffect(() => {
    const meta = pageMeta(pathname);
    if (meta) applyDocumentMeta(meta);
  }, [pathname]);

  if (!page) return null;
  const example = page.example;
  function startExample(prompt: string) {
    saveLandingKickoff(prompt);
    void clearLandingFile();
    window.location.assign("/register");
  }
  const related = page.related
    .map(path => landingPage(path, locale))
    .filter((item): item is LandingPageData => Boolean(item));

  return <div className="landing-page lp-page" id="top">
    <header>
      <div className="wrap lp-header">
        <a className="brand" href="/">
          <img alt="NESTDEV" className="brand-logo" src="/landing/nestdev-logo.webp"/>
          <span className="tagline">{t("landingPage.tagline")}</span>
        </a>
        <nav>
          <a href="/">{t("landingPage.nav.home")}</a>
          <a href="/showcase">{t("landingPage.nav.showcase")}</a>
          <a href="/pricing">{t("landingPage.nav.pricing")}</a>
          <a href="/blog">{t("landingPage.nav.blog")}</a>
          <a href="/legal">{t("landingPage.nav.legal")}</a>
          <span className="nav-locale"><LocaleSwitch value={locale} onChange={applyLanguage}/></span>
          <span className="nav-auth">
            <a className="btn-login" href="/login">{t("landingPage.nav.login")}</a>
            <a className="cta" href="/register">{t("landingPage.nav.create")}</a>
          </span>
        </nav>
        <div className="lp-mobile-tools">
          <span className="nav-locale"><LocaleSwitch value={locale} onChange={applyLanguage}/></span>
          <a className="cta lp-mobile-cta" href="/register">{t("landingPage.nav.start")}</a>
        </div>
      </div>
    </header>
    <main>
      {example ? <section className="section lp-example lp-example-hero" id="example">
        <div className="wrap lp-example-grid">
          <div className="lp-example-media">
            <img src={page.image} alt={example.alt}/>
          </div>
          <div className="lp-example-copy">
            <span className="eyebrow">{example.label ?? t("landingPage.example.eyebrow")}</span>
            <h1>{example.title}</h1>
            <p>{example.text}</p>
            {example.promptForm && <TryPromptForm prompts={page.prompts}/>}
            <ul className="lp-example-points">
              {example.points.map(point => <li key={point}>{point}</li>)}
            </ul>
            {!example.promptForm && <button className="cta lp-example-cta" type="button" onClick={() => startExample(example.prompt)}>
              {example.cta} <span>→</span>
            </button>}
          </div>
        </div>
      </section> : <section className="hero lp-hero">
        <div className="wrap lp-hero-copy">
          <span className="eyebrow">{page.eyebrow}</span>
          <h1>{page.h1}</h1>
          <p className="lead">{page.lead}</p>
          <TryPromptForm prompts={page.prompts}/>
        </div>
      </section>}
      <section className="section" id="benefits">
        <div className="wrap">
          <div className="section-head">
            <div>
              <span className="eyebrow">{t("landingPage.benefits.eyebrow")}</span>
              <h2>{t("landingPage.benefits.title")}</h2>
            </div>
            <p>{t("landingPage.benefits.lead")}</p>
          </div>
          <div className="lp-benefits">
            {page.benefits.map(item => <article className="lp-benefit" key={item.title}>
              <h3>{item.title}</h3>
              <p>{item.text}</p>
            </article>)}
          </div>
        </div>
      </section>
      {!example && <section className="section" id="how">
        <div className="wrap">
          <div className="section-head">
            <div>
              <span className="eyebrow">{t("landingPage.how.eyebrow")}</span>
              <h2>{t("landingPage.how.title")}</h2>
            </div>
          </div>
          <div className="steps">
            {page.steps.map((step, index) => <article className="step" key={step.title}>
              <span className="num">{String(index + 1).padStart(2, "0")}</span>
              <h3>{step.title}</h3>
              <p>{step.text}</p>
            </article>)}
          </div>
        </div>
      </section>}
      <section className="section" id="faq">
        <div className="wrap">
          <div className="section-head">
            <div>
              <span className="eyebrow">{t("landingPage.faq.eyebrow")}</span>
              <h2>{t("landingPage.faq.title")}</h2>
            </div>
          </div>
          <div className="lp-faq">
            {page.faq.map(item => <article className="lp-faq-item" key={item.question}>
              <h3>{item.question}</h3>
              <p>{item.answer}</p>
            </article>)}
          </div>
        </div>
      </section>
      {related.length > 0 && <section className="section" aria-labelledby="lp-related-title">
        <div className="wrap">
          <div className="section-head">
            <div>
              <span className="eyebrow">{t("landingPage.related.eyebrow")}</span>
              <h2 id="lp-related-title">{t("landingPage.related.title")}</h2>
            </div>
          </div>
          <div className="lp-related">
            {related.map(item => <a className="lp-related-card" href={item.path} key={item.path}>
              <strong>{item.crumb}</strong>
              <span>{item.lead}</span>
            </a>)}
          </div>
        </div>
      </section>}
      <section className="final">
        <div className="wrap">
          <div className="final-inner">
            <div>
              <span className="eyebrow">{t("landingPage.final.eyebrow")}</span>
              <h2>{t("landingPage.final.title")}</h2>
              <p>{t("landingPage.final.text")}</p>
            </div>
            <a className="cta" href="/register">{t("landingPage.final.cta")} <span>→</span></a>
          </div>
        </div>
      </section>
    </main>
    <footer>
      <div className="wrap foot">
        <a className="brand" href="/">
          <img alt="NESTDEV" className="brand-logo footer-logo" src="/landing/nestdev-logo.webp"/>
        </a>
        <nav className="lp-foot-links">
          <a href="/">{t("landingPage.nav.home")}</a>
          <a href="/showcase">{t("landingPage.nav.showcase")}</a>
          <a href="/pricing">{t("landingPage.nav.pricing")}</a>
          <a href="/blog">{t("landingPage.nav.blog")}</a>
          <a href="/legal">{t("landingPage.nav.legal")}</a>
          <a href="/login">{t("landingPage.nav.login")}</a>
        </nav>
        <span>© 2026 NestDev</span>
      </div>
    </footer>
  </div>;
}
