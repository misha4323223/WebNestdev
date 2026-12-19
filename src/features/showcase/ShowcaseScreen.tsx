import { useEffect, useRef, useState, type FormEvent } from "react";
import { applyDocumentMeta } from "../../site/document-meta";
import { pageMeta } from "../../site/routes";
import { clearLandingFile, saveLandingKickoff } from "../../lib/landing-kickoff";
import {
  SHOWCASE_IDEAS,
  SHOWCASE_PATH,
  SHOWCASE_PROJECTS,
  showcaseCategoryLabel,
  type ShowcaseProject,
} from "./showcase";
import { SpeakerModel } from "./SpeakerModel";
import "./showcase.css";

/**
 * Витрина: примеры проектов, которые собирает ИИ-агент NestDev.
 *
 * Страница статичная и открывается без входа. Карточки берут данные из `showcase.ts`,
 * «Создать похожий проект» подставляет запрос в поле внизу, а отправка формы сохраняет запрос
 * в `landing-kickoff` и ведёт на регистрацию: после входа агент сразу начинает проект.
 */
export function ShowcaseScreen({ path: initialPath }: { path?: string } = {}) {
  const pathname = typeof initialPath === "string" ? initialPath : window.location.pathname;
  const [idea, setIdea] = useState("");
  const ideaRef = useRef<HTMLTextAreaElement>(null);
  const finalRef = useRef<HTMLElement>(null);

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
          <small>Пространство для ваших идей и проектов</small>
        </a>
        <nav className="nav">
          <a href="/">Главная</a>
          <a className="active" href={SHOWCASE_PATH} aria-current="page">Витрина</a>
          <a href="/blog">Блог</a>
          <a href="/legal">Документы</a>
          <a href="/login">Войти</a>
          <a className="btn" href="/register">Создать проект ↗</a>
        </nav>
        <a className="btn mobile-start" href="/register">Начать ↗</a>
      </div>
    </header>

    <main>
      <section className="hero">
        <div className="wrap hero-grid">
          <div>
            <h1>Всё для реализации <em>ваших идей</em></h1>
            <p className="lead">Сайт, интернет-магазин, веб-приложение или игра — опишите задачу обычными словами, а ИИ-агент NestDev поможет собрать первую версию. Посмотрите примеры и возьмите готовый запрос за основу.</p>
            <div className="hero-actions">
              <a className="btn" href="#works">Смотреть проекты <span>↓</span></a>
              <a className="btn ghost" href="/register">Создать с ИИ ↗</a>
            </div>
            <p className="hero-note">Демонстрационные концепты показывают внешний вид и сценарии проектов. Состав функций зависит от задачи и выбранного тарифа.</p>
          </div>
          <div className="hero-art" aria-label="Визуальная композиция проекта NestDev">
            <div className="art-glow" aria-hidden="true"/>
            <div className="art-grid" aria-hidden="true"/>
            <div className="art-orbit" aria-hidden="true"/>
            <div className="art-orbit art-orbit-inner" aria-hidden="true"/>
            <span className="art-dot dot-a" aria-hidden="true"/>
            <span className="art-dot dot-b" aria-hidden="true"/>
            <span className="art-dot dot-c" aria-hidden="true"/>
            <span className="art-dot dot-d" aria-hidden="true"/>
            <div className="art-core"><img src="/landing/workspace.webp" alt="Золотой знак NestDev с символом кода"/></div>
            <div className="float-chip chip-a">Описание задачи</div>
            <div className="float-chip chip-b">ИИ собирает проект</div>
            <div className="float-chip chip-c">Проверка результата</div>
            <div className="float-chip chip-d">Публикация</div>
          </div>
        </div>
      </section>

      <section className="section" id="works">
        <div className="wrap">
          <div className="section-head">
            <div>
              <h2>Примеры проектов,<br/>с которых можно начать</h2>
            </div>
            <p>Не просто красивые макеты — идеи с понятной задачей, ключевыми функциями и готовым запросом для старта.</p>
          </div>

          <div className="grid">
            {SHOWCASE_PROJECTS.map(project => <ProjectCard
              key={project.slug}
              project={project}
              onTry={makeSimilar}/>)}
          </div>
        </div>
      </section>


      <section className="final" ref={finalRef}>
        <div className="wrap">
          <div className="final-box">
            <div>
              <h2>Что хотите создать?</h2>
              <p>Начните с описания. Не нужно заранее выбирать шаблон или формулировать техническое задание идеально.</p>
            </div>
            <div>
              <form className="prompt-form" id="ideaForm" onSubmit={submit}>
                <textarea
                  ref={ideaRef}
                  id="ideaInput"
                  placeholder="Например: сайт студии дизайна с портфолио, услугами и формой заявки…"
                  aria-label="Опишите идею проекта"
                  value={idea}
                  onChange={event => setIdea(event.target.value)}/>
                <div className="form-foot">
                  <span className="hint">Запрос можно изменить перед запуском</span>
                  <button className="send" id="ideaSend" type="submit" disabled={!idea.trim()} aria-label="Создать проект">→</button>
                </div>
              </form>
              <div className="example-chips">
                {SHOWCASE_IDEAS.map(item => <button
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
          <small>ИИ ДЛЯ СОЗДАНИЯ ПРОЕКТОВ</small>
        </a>
        <div className="footlinks">
          <a href="/">Главная</a>
          <a href={SHOWCASE_PATH}>Витрина</a>
          <a href="/blog">Блог</a>
          <a href="/legal">Документы</a>
          <a href="/login">Войти</a>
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
        <span className="category">{showcaseCategoryLabel(project.category)}</span>
      </div>
      <h3>{project.title}</h3>
      <p className="summary">{project.summary}</p>
      <div className="prompt">
        <label>Запрос для ИИ-агента</label>
        <p>«{project.prompt}»</p>
      </div>
      <div className="features">
        {project.result.map(item => <span key={item}>{item}</span>)}
      </div>
      <div className="card-actions">
        <button type="button" className="try" onClick={() => onTry(project.launchPrompt)}>Создать похожий проект ↗</button>
        <a className="more" href={project.landing}>{project.landingLabel} →</a>
      </div>
    </div>
  </article>;
}

/** Интерактивная 3D-модель умной колонки: WebGL-сцена, вращение мышью или пальцем. */
function ModelScene() {
  return <>
    <div className="model-stage">
      <div className="model-orbit"/>
      <div className="model-shadow"/>
      <SpeakerModel/>
    </div>
    <div className="model-controls">Потяните мышью или пальцем — <b>вращайте модель</b></div>
    <div className="model-label">3D-МОДЕЛЬ</div>
  </>;
}
