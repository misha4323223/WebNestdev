import { useEffect } from "react";
import { applyDocumentMeta } from "../../site/document-meta";
import { pageMeta } from "../../site/routes";
import { landingPage, type LandingPageData } from "./landing-pages";
import { TryPromptForm } from "./TryPromptForm";
import "../landing/landing.css";
import "./landing-pages.css";

/**
 * Общий экран посадочных страниц: шапка, H1, выгоды, шаги, вопросы, смежные ссылки и призыв
 * к действию. Тексты приходят из `landing-pages.ts`, поэтому новый адрес не требует нового
 * компонента. Страница пререндерится в готовый HTML и открывается без входа.
 */
export function LandingPageScreen({ path: initialPath }: { path?: string } = {}) {
  // `path` передаёт серверный рендер сборки: в Node нет `window`, а данные страницы те же.
  const pathname = typeof initialPath === "string" ? initialPath : window.location.pathname;
  const page = landingPage(pathname);

  useEffect(() => {
    const meta = pageMeta(pathname);
    if (meta) applyDocumentMeta(meta);
  }, [pathname]);

  if (!page) return null;
  const related = page.related
    .map(path => landingPage(path))
    .filter((item): item is LandingPageData => Boolean(item));

  return <div className="landing-page lp-page" id="top">
    <header>
      <div className="wrap lp-header">
        <a className="brand" href="/">
          <img alt="NESTDEV" className="brand-logo" src="/landing/nestdev-logo.webp"/>
          <span className="tagline">НЕЙРОСЕТЬ ДЛЯ СОЗДАНИЯ САЙТОВ И ПРИЛОЖЕНИЙ</span>
        </a>
        <nav>
          <a href="/">Главная</a>
          <a href="/showcase">Витрина</a>
          <a href="/blog">Блог</a>
          <a href="/legal">Документы</a>
          <span className="nav-auth">
            <a className="btn-login" href="/login">Войти</a>
            <a className="cta" href="/register">Создать проект</a>
          </span>
        </nav>
        <a className="cta lp-mobile-cta" href="/register">Начать</a>
      </div>
    </header>
    <main>
      <section className="hero lp-hero">
        <div className="wrap lp-hero-copy">
          <span className="eyebrow">{page.eyebrow}</span>
          <h1>{page.h1}</h1>
          <p className="lead">{page.lead}</p>
          <TryPromptForm prompts={page.prompts}/>
        </div>
      </section>
      <section className="section" id="benefits">
        <div className="wrap">
          <div className="section-head">
            <div>
              <span className="eyebrow">Возможности</span>
              <h2>Что даёт NestDev</h2>
            </div>
            <p>Инструменты платформы для вашей задачи — от первой версии до публикации.</p>
          </div>
          <div className="lp-benefits">
            {page.benefits.map(item => <article className="lp-benefit" key={item.title}>
              <h3>{item.title}</h3>
              <p>{item.text}</p>
            </article>)}
          </div>
        </div>
      </section>
      <section className="section" id="how">
        <div className="wrap">
          <div className="section-head">
            <div>
              <span className="eyebrow">Как это работает</span>
              <h2>Три шага до результата</h2>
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
      </section>
      <section className="section" id="faq">
        <div className="wrap">
          <div className="section-head">
            <div>
              <span className="eyebrow">Вопросы и ответы</span>
              <h2>Частые вопросы</h2>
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
              <span className="eyebrow">Ещё на платформе</span>
              <h2 id="lp-related-title">Похожие страницы</h2>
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
              <span className="eyebrow">Попробуйте сейчас</span>
              <h2>Опишите идею — агент начнёт работу</h2>
              <p>Регистрация занимает минуту. Войти можно через Яндекс ID или VK ID.</p>
            </div>
            <a className="cta" href="/register">Создать проект <span>→</span></a>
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
          <a href="/">Главная</a>
          <a href="/showcase">Витрина</a>
          <a href="/blog">Блог</a>
          <a href="/legal">Документы</a>
          <a href="/login">Войти</a>
        </nav>
        <span>© 2026 NestDev</span>
      </div>
    </footer>
  </div>;
}
