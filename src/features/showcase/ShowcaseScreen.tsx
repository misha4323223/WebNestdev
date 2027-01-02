import { useEffect, useRef, useState, type FormEvent } from "react";
import { LocaleSwitch } from "../../components/LocaleSwitch";
import { applyLanguage } from "../../lib/preferences";
import { useI18n } from "../../lib/i18n/use-i18n";
import { applyDocumentMeta } from "../../site/document-meta";
import { pageMeta } from "../../site/routes";
import { clearLandingFile, saveLandingKickoff } from "../../lib/landing-kickoff";
import {
  SHOWCASE_PATH,
  showcaseCategoryLabel,
  showcaseIdeas,
  showcaseProjects,
  type ShowcaseProject,
} from "./showcase";
import { landingPage } from "../landing-pages/landing-pages";
import { SpeakerModel } from "./SpeakerModel";
import { CommunityShowcase } from "./CommunityShowcase";
import "./showcase.css";

/** Посадочные, на которые не ведёт ни одна карточка примера. */
const MORE_PAGES = ["/sajt-vizitka", "/sajt-dlya-kompanii", "/sajt-dlya-salona-krasoty", "/sajt-dlya-uslug", "/sajt-dostavki-edy", "/sajt-dlya-proizvodstva", "/sozdat-crm"];

/**
 * Витрина: примеры проектов, которые собирает ИИ-агент NestDev.
 *
 * Страница статичная и открывается без входа. Карточки берут данные из `showcase.ts`
 * (английские тексты — в `showcase.en.ts`), «Создать похожий проект» подставляет запрос
 * в поле внизу, а отправка формы сохраняет запрос в `landing-kickoff` и ведёт на регистрацию:
 * после входа агент сразу начинает проект.
 */
export function ShowcaseScreen({ path: initialPath }: { path?: string } = {}) {
  const { t, locale } = useI18n();
  const pathname = typeof initialPath === "string" ? initialPath : window.location.pathname;
  const [idea, setIdea] = useState("");
  const ideaRef = useRef<HTMLTextAreaElement>(null);
  const finalRef = useRef<HTMLElement>(null);
  const projects = showcaseProjects("all", locale);
  const ideas = showcaseIdeas(locale);

  useEffect(() => {
    const meta = pageMeta(pathname);
    if (meta) applyDocumentMeta(meta);
  }, [pathname]);

  function chooseExample(prompt: string) {
    setIdea(prompt);
    ideaRef.current?.focus();
  }

  function makeSimilar(prompt: string) {
    setIdea(prompt);
    finalRef.current?.scrollIntoView({ behavior: "smooth" });
    window.setTimeout(() => ideaRef.current?.focus(), 500);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = idea.trim();
    if (!text) return;
    saveLandingKickoff(text);
    void clearLandingFile();
    window.location.assign("/register");
  }

  return <div className="sc-page" id="top">
    <header>
      <div className="wrap head">
        <a className="brand" href="/">
          <img className="brand-logo" src="/landing/nestdev-logo.webp" alt="NestDev"/>
          <small>{t("showcase.page.tagline")}</small>
        </a>
        <nav className="nav">
          <a href="/">{t("showcase.page.nav.home")}</a>
          <a className="active" href={SHOWCASE_PATH} aria-current="page">{t("showcase.page.nav.showcase")}</a>
          <a href="/blog">{t("showcase.page.nav.blog")}</a>
          <a href="/legal">{t("showcase.page.nav.legal")}</a>
          <span className="locale-desktop"><LocaleSwitch value={locale} onChange={applyLanguage}/></span>
          <a href="/login">{t("showcase.page.nav.login")}</a>
          <a className="btn" href="/register">{t("showcase.page.nav.create")} ↗</a>
        </nav>
        <div className="mobile-tools">
          <LocaleSwitch value={locale} onChange={applyLanguage}/>
          <a className="btn mobile-start" href="/register">{t("showcase.page.nav.start")} ↗</a>
        </div>
      </div>
    </header>

    <main>
      <section className="hero">
        <div className="wrap hero-grid">
          <div>
            <h1>{t("showcase.page.hero.titleBefore")}<em>{t("showcase.page.hero.titleEm")}</em>{t("showcase.page.hero.titleAfter")}</h1>
            <p className="lead">{t("showcase.page.hero.lead")}</p>
            <div className="hero-actions">
              <a className="btn" href="#works">{t("showcase.page.hero.watch")} <span>↓</span></a>
              <a className="btn ghost" href="/register">{t("showcase.page.hero.createAi")} ↗</a>
            </div>
            <p className="hero-note">{t("showcase.page.hero.note")}</p>
          </div>
          <div className="hero-art" aria-label={t("showcase.page.hero.artAria")}>
            <div className="art-glow" aria-hidden="true"/>
            <div className="art-grid" aria-hidden="true"/>
            <div className="art-orbit" aria-hidden="true"/>
            <div className="art-orbit art-orbit-inner" aria-hidden="true"/>
            <span className="art-dot dot-a" aria-hidden="true"/>
            <span className="art-dot dot-b" aria-hidden="true"/>
            <span className="art-dot dot-c" aria-hidden="true"/>
            <span className="art-dot dot-d" aria-hidden="true"/>
            <div className="art-core"><img src="/landing/workspace.webp" alt={t("showcase.page.hero.artAlt")}/></div>
            <div className="float-chip chip-a">{t("showcase.page.hero.chipTask")}</div>
            <div className="float-chip chip-b">{t("showcase.page.hero.chipBuild")}</div>
            <div className="float-chip chip-c">{t("showcase.page.hero.chipCheck")}</div>
            <div className="float-chip chip-d">{t("showcase.page.hero.chipPublish")}</div>
          </div>
        </div>
      </section>

      <section className="section" id="works">
        <div className="wrap">
          <div className="section-head">
            <div>
              <h2>{t("showcase.page.works.titleLine1")}<br/>{t("showcase.page.works.titleLine2")}</h2>
            </div>
            <p>{t("showcase.page.works.lead")}</p>
          </div>

          <div className="grid">
            {projects.map(project => <ProjectCard
              key={project.slug}
              project={project}
              onTry={makeSimilar}/>)}
          </div>
          <nav className="more-pages" aria-label={t("showcase.page.works.more")}>
            <span>{t("showcase.page.works.more")}</span>
            {MORE_PAGES.map(path => <a key={path} href={path}>{landingPage(path, locale)?.crumb}</a>)}
          </nav>
        </div>
      </section>

      <CommunityShowcase/>

      <section className="final" ref={finalRef}>
        <div className="wrap">
          <div className="final-box">
            <div>
              <h2>{t("showcase.page.final.title")}</h2>
              <p>{t("showcase.page.final.lead")}</p>
            </div>
            <div>
              <form className="prompt-form" id="ideaForm" onSubmit={submit}>
                <textarea
                  ref={ideaRef}
                  id="ideaInput"
                  placeholder={t("showcase.page.final.placeholder")}
                  aria-label={t("showcase.page.final.aria")}
                  value={idea}
                  onChange={event => setIdea(event.target.value)}/>
                <div className="form-foot">
                  <span className="hint">{t("showcase.page.final.hint")}</span>
                  <button className="send" id="ideaSend" type="submit" disabled={!idea.trim()} aria-label={t("showcase.page.final.send")}>→</button>
                </div>
              </form>
              <div className="example-chips">
                {ideas.map(item => <button
                  key={item.label}
                  type="button"
                  onClick={() => chooseExample(item.prompt)}>
                  {item.label}
                </button>)}
              </div>
            </div>
          </div>
        </div>
      </section>
    </main>

    <footer>
      <div className="wrap foot">
        <a className="brand" href="/">
          <img className="brand-logo" src="/landing/nestdev-logo.webp" alt="NestDev"/>
          <small>{t("showcase.page.footer.tagline")}</small>
        </a>
        <div className="footlinks">
          <a href="/">{t("showcase.page.nav.home")}</a>
          <a href={SHOWCASE_PATH}>{t("showcase.page.nav.showcase")}</a>
          <a href="/blog">{t("showcase.page.nav.blog")}</a>
          <a href="/legal">{t("showcase.page.nav.legal")}</a>
          <a href="/login">{t("showcase.page.nav.login")}</a>
        </div>
        <span>© 2026 NestDev</span>
      </div>
    </footer>
  </div>;
}

function ProjectCard({ project, onTry }: {
  project: ShowcaseProject;
  onTry: (prompt: string) => void;
}) {
  const { t, locale } = useI18n();
  const isModel = project.slug === "forma";
  return <article className="card" id={project.slug} data-cat={project.category}>
    <div className={"scene" + (isModel ? " model-scene" : "")}>
      {isModel ? <ModelScene/> : <div className="browser">
        <div className="browser-bar"><i/><i/><i/><div className="browser-url">{project.address}  ·  ⌕  ☆</div></div>
        <div className="browser-shot">
          <img src={project.image} alt={project.imageAlt} loading="lazy"/>
        </div>
      </div>}
    </div>
    <div className="card-body">
      <div className="card-top">
        <span className="tag">{project.tag}</span>
        <span className="category">{showcaseCategoryLabel(project.category, locale)}</span>
      </div>
      <h3>{project.title}</h3>
      <p className="summary">{project.summary}</p>
      <div className="prompt">
        <label>{t("showcase.page.card.promptLabel")}</label>
        <p>«{project.prompt}»</p>
      </div>
      <div className="features">
        {project.result.map(item => <span key={item}>{item}</span>)}
      </div>
      <div className="card-actions">
        <button type="button" className="try" onClick={() => onTry(project.launchPrompt)}>{t("showcase.page.card.try")}</button>
        <a className="more" href={project.landing}>{project.landingLabel} →</a>
      </div>
    </div>
  </article>;
}

/** Интерактивная 3D-модель умной колонки: WebGL-сцена, вращение мышью или пальцем. */
function ModelScene() {
  const { t } = useI18n();
  return <>
    <div className="model-stage">
      <div className="model-orbit"/>
      <div className="model-shadow"/>
      <SpeakerModel/>
    </div>
    <div className="model-controls">{t("showcase.page.model.controls")}<b>{t("showcase.page.model.controlsBold")}</b></div>
    <div className="model-label">{t("showcase.page.model.label")}</div>
  </>;
}
