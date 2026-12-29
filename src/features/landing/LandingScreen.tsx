import { useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { AuthModal, type AuthModalRequest } from "./AuthModal";
import { useTypewriterHint } from "./useTypewriterHint";
import { LocaleSwitch } from "../../components/LocaleSwitch";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { MessageKey } from "../../lib/i18n/messages";
import { applyLanguage } from "../../lib/preferences";
import { clearLandingFile, saveLandingFile, saveLandingKickoff } from "../../lib/landing-kickoff";
import { LANDING_PAGES, landingPages } from "../landing-pages/landing-pages";
import { blogPath, blogPosts } from "../blog/blog-posts";
import { HOME_FAQ } from "../../site/home-faq";
import { MOBILE_APP_LINK_PROPS } from "../mobile-app/AppDownload";
import { reportLandingVisit } from "./landing-visit";

// Ссылки на все посадочные страницы видны в карточках направлений: с главной поисковик
// и человек попадают на каждую страницу.
const BEGINNER_LANDING_PAGES = LANDING_PAGES.filter(page => page.audience === "beginner");
const DEVELOPER_LANDING_PAGES = LANDING_PAGES.filter(page => page.audience === "developer");
import "./landing.css";
import "../landing-pages/landing-pages.css";

/**
 * Публичный лендинг для гостя. Разметка, тексты и стили перенесены из присланного файла
 * «для фрибаф.html»; стили ограничены обёрткой .landing-page (см. landing.css).
 *
 * Кнопки «Регистрация» и «Вход» открывают модальное окно. Ссылки ведут на отдельные
 * SEO-страницы `/register` и `/login`: обычный клик перехватывается, а прямые ссылки и
 * открытие в новой вкладке работают без JS.
 */
export const LANDING_TITLE = "NestDev – Создавайте большие идеи вместе с Агентом";
export const LANDING_START_HREF = "/register";
export const LANDING_LOGIN_HREF = "/login";

// Подсказки в поле ввода печатаются по очереди, как на машинке; текст берётся из словаря.
const PROMPT_HINT_KEYS: MessageKey[] = [
  "landing.hero.hint.1",
  "landing.hero.hint.2",
  "landing.hero.hint.3",
  "landing.hero.hint.4",
  "landing.hero.hint.5",
  "landing.hero.hint.6",
  "landing.hero.hint.7",
  "landing.hero.hint.8",
];

type KindId = "website" | "mobile" | "design" | "slides" | "animation" | "data" | "game" | "document" | "sheet";

const KINDS: { id: KindId; labelKey: MessageKey; promptKey: MessageKey }[] = [
  { id: "website", labelKey: "landing.kind.website", promptKey: "landing.kindPrompt.website" },
  { id: "mobile", labelKey: "landing.kind.mobile", promptKey: "landing.kindPrompt.mobile" },
  { id: "design", labelKey: "landing.kind.design", promptKey: "landing.kindPrompt.design" },
  { id: "slides", labelKey: "landing.kind.slides", promptKey: "landing.kindPrompt.slides" },
  { id: "animation", labelKey: "landing.kind.animation", promptKey: "landing.kindPrompt.animation" },
  { id: "data", labelKey: "landing.kind.data", promptKey: "landing.kindPrompt.data" },
  { id: "game", labelKey: "landing.kind.game", promptKey: "landing.kindPrompt.game" },
  { id: "document", labelKey: "landing.kind.document", promptKey: "landing.kindPrompt.document" },
  { id: "sheet", labelKey: "landing.kind.sheet", promptKey: "landing.kindPrompt.sheet" },
];

function KindIcon({ id }: { id: KindId }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {id === "website" && <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18"/><circle className="k-dot k-dot1" cx="6.2" cy="7" r=".8" fill="currentColor" stroke="none"/><circle className="k-dot k-dot2" cx="8.6" cy="7" r=".8" fill="currentColor" stroke="none"/></>}
    {id === "mobile" && <><rect x="7" y="3" width="10" height="18" rx="2"/><path className="k-home" d="M10.5 18h3"/></>}
    {id === "design" && <><rect className="k-dash" x="4" y="5" width="14" height="14" rx="2" strokeDasharray="2.5 2.5"/><path className="k-cursor" d="M13 12l6.5 2.3-2.8 1-1 2.8z"/></>}
    {id === "slides" && <><rect x="4" y="7" width="16" height="12" rx="2"/><path className="k-slide-top" d="M8 4h7"/><path className="k-slide-line k-slide-line1" d="M8.5 11h7"/><path className="k-slide-line k-slide-line2" d="M8.5 14.5h4"/></>}
    {id === "animation" && <><rect x="3" y="5" width="18" height="14" rx="2"/><path className="k-play" d="M10 9l5 3-5 3z"/><path className="k-film" d="M7 5v14M17 5v14"/></>}
    {id === "data" && <><path className="k-bar k-bar1" d="M7 19v-8"/><path className="k-bar k-bar2" d="M12 19V5"/><path className="k-bar k-bar3" d="M17 19v-5"/></>}
    {id === "game" && <><rect x="4" y="15" width="16" height="4" rx="2"/><g className="k-stick"><path d="M12 15V10"/><circle cx="12" cy="7.5" r="2.5"/></g></>}
    {id === "document" && <><path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/><path className="k-doc-line k-doc-line1" d="M10 12h5"/><path className="k-doc-line k-doc-line2" d="M10 16h5"/></>}
    {id === "sheet" && <><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 10h16M4 15h16M10 4v16"/><rect className="k-cell" x="10" y="10" width="5" height="5" fill="currentColor" stroke="none"/></>}
  </svg>;
}

// Вход и регистрация с лендинга открываются в модальном окне; адрес `?auth=…` тоже открывает его.
// Возврат от Яндекс ID / VK ID с ошибкой и ссылки из писем приходят параметрами и открывают нужный экран.
function formatFileSize(bytes: number, locale: string) {
  const kb = bytes / 1024;
  const value = kb >= 1024 ? (kb / 1024).toFixed(1) : String(Math.max(1, Math.round(kb)));
  const unit = kb >= 1024 ? (locale === "ru" ? "МБ" : "MB") : (locale === "ru" ? "КБ" : "KB");
  return value + " " + unit;
}

function authRequestFromUrl(): AuthModalRequest | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const auth = params.get("auth");
  const yandex = params.get("yandex_login");
  const vk = params.get("vk_login");
  const verify = params.get("verify_email");
  const reset = params.get("reset_password");
  if (!auth && !yandex && !vk && !verify && !reset) return null;
  return {
    mode: auth === "register" ? "register" : "login",
    notice: yandex ? { provider: "yandex", status: yandex } : vk ? { provider: "vk", status: vk } : undefined,
    verifyToken: verify,
    resetToken: reset,
  };
}

export function LandingScreen({ onAuthenticated }: { onAuthenticated: () => void }) {
  const { t, locale } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const [openMenuGroup, setOpenMenuGroup] = useState<"blog" | "beginners" | "developers" | null>(null);
  const [openDrop, setOpenDrop] = useState<"blog" | "beginners" | "developers" | null>(null);
  const [appModal, setAppModal] = useState(false);
  const dropRef = useRef<HTMLDivElement>(null);
  const [prompt, setPrompt] = useState("");
  const [selectedKind, setSelectedKind] = useState<KindId | null>(null);
  const hints = useMemo(() => PROMPT_HINT_KEYS.map(key => t(key)), [t]);
  const hintText = useTypewriterHint(hints, Boolean(selectedKind));
  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [authRequest, setAuthRequest] = useState<AuthModalRequest | null>(() => authRequestFromUrl());
  const [canPrevKind, setCanPrevKind] = useState(false);
  const [canNextKind, setCanNextKind] = useState(true);
  const kindsTrack = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const promptInput = useRef<HTMLTextAreaElement>(null);

  // Поле растёт по строкам: фиксированная высота прокручивала текст и обрезала начало.
  useEffect(() => {
    const input = promptInput.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
  }, [prompt, attachedFile]);

  function updateKindArrows() {
    const track = kindsTrack.current;
    if (!track) return;
    setCanPrevKind(track.scrollLeft > 4);
    setCanNextKind(track.scrollLeft + track.clientWidth < track.scrollWidth - 4);
  }

  useEffect(() => {
    updateKindArrows();
    window.addEventListener("resize", updateKindArrows);
    return () => window.removeEventListener("resize", updateKindArrows);
  }, []);

  function scrollKinds(direction: -1 | 1) {
    const track = kindsTrack.current;
    if (!track) return;
    track.scrollBy({ left: direction * Math.max(152, track.clientWidth * 0.8), behavior: "smooth" });
  }

  // Меню закрывается по Escape, а прокрутка страницы под ним блокируется.
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setMenuOpen(false); };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [menuOpen]);

  // Первый заход на главную: метка посетителя уходит на сервер один раз на устройство.
  useEffect(() => {
    void reportLandingVisit();
  }, []);

  // Выпадающие списки в шапке открываются только по нажатию. Закрываем их кликом мимо и по Escape.
  useEffect(() => {
    if (!openDrop) return;
    const onDown = (event: PointerEvent) => {
      if (dropRef.current && !dropRef.current.contains(event.target as Node)) setOpenDrop(null);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpenDrop(null); };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openDrop]);

  useEffect(() => {
    if (!appModal) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setAppModal(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [appModal]);

  // Скачивание начинается только после подтверждения в окне «Скачать приложение?».
  function confirmAppDownload() {
    setAppModal(false);
    const link = document.createElement("a");
    Object.assign(link, MOBILE_APP_LINK_PROPS);
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function toggleDrop(id: "blog" | "beginners" | "developers") {
    setOpenDrop(current => current === id ? null : id);
  }

  function go(event: MouseEvent<HTMLAnchorElement>, next: () => void) {
    // Средний клик и клик с модификатором оставляем браузеру: пусть откроется новая вкладка.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setMenuOpen(false);
    next();
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const keys = ["auth", "yandex_login", "vk_login", "verify_email", "reset_password"];
    if (!keys.some(key => params.has(key))) return;
    for (const key of keys) params.delete(key);
    const query = params.toString();
    window.history.replaceState(null, "", window.location.pathname + (query ? "?" + query : "") + window.location.hash);
  }, []);

  function openRegister(promptReady = false) {
    setAuthRequest({ mode: "register", promptReady });
  }

  function openLogin() {
    setAuthRequest({ mode: "login" });
  }

  // С заполненным запросом «Начать» запоминает его, открывает окно регистрации и после входа
  // сразу создаёт проект с этим запросом. Файл лежит отдельно (IndexedDB), чтобы пережить
  // вход через внешний сервис и загрузку страницы.
  async function submitPrompt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!prompt.trim()) return;
    const kind = KINDS.find(item => item.id === selectedKind);
    saveLandingKickoff(prompt, kind ? t(kind.labelKey) : undefined);
    if (attachedFile) await saveLandingFile(attachedFile);
    else await clearLandingFile();
    setMenuOpen(false);
    openRegister(true);
  }

  const closeMenu = () => { setMenuOpen(false); setOpenMenuGroup(null); };
  const toggleMenuGroup = (id: "blog" | "beginners" | "developers") => setOpenMenuGroup(current => current === id ? null : id);
  const selectedKindMeta = KINDS.find(kind => kind.id === selectedKind);
  // Свежие статьи на главной: ссылка с главной сокращает путь робота до новой статьи.
  // Блог публикуется на русском, поэтому в английской версии лендинга блока нет.
  const allPosts = blogPosts(locale);
  const latestPosts = locale === "ru" ? allPosts.slice(0, 3) : [];
  const pagesByLocale = landingPages(locale);
  const beginnerPages = pagesByLocale.filter(page => page.audience === "beginner");
  const developerPages = pagesByLocale.filter(page => page.audience === "developer");

  return <div className="landing-page" id="top">
    <header>
      <div className="wrap" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <a className="brand" href="#top">
          <img alt="NESTDEV" className="brand-logo" src="/landing/nestdev-logo.webp"/>
          <span className="tagline">{t("landing.header.tagline")}</span>
        </a>
        <nav ref={dropRef}>
          <div className={"nav-drop" + (openDrop === "developers" ? " open" : "")}>
            <button type="button" className="nav-drop-toggle" aria-expanded={openDrop === "developers"} onClick={() => toggleDrop("developers")}>
              {t("landing.nav.developers")}
              <svg className="nav-drop-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
            </button>
            <div className="nav-drop-menu">
              <div className="nav-drop-panel">
                {developerPages.map(page => <a key={page.path} href={page.path} onClick={() => setOpenDrop(null)}>{page.crumb}</a>)}
              </div>
            </div>
          </div>
          <div className={"nav-drop" + (openDrop === "beginners" ? " open" : "")}>
            <button type="button" className="nav-drop-toggle two-line" aria-expanded={openDrop === "beginners"} onClick={() => toggleDrop("beginners")}>
              {t("landing.nav.beginners")}
              <svg className="nav-drop-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
            </button>
            <div className="nav-drop-menu">
              <div className="nav-drop-panel">
                {beginnerPages.map(page => <a key={page.path} href={page.path} onClick={() => setOpenDrop(null)}>{page.crumb}</a>)}
              </div>
            </div>
          </div>
          <div className={"nav-drop" + (openDrop === "blog" ? " open" : "")}>
            <button type="button" className="nav-drop-toggle" aria-expanded={openDrop === "blog"} onClick={() => toggleDrop("blog")}>
              {t("landing.nav.blog")}
              <svg className="nav-drop-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
            </button>
            <div className="nav-drop-menu">
              <div className="nav-drop-panel blog">
                {allPosts.map(post => <a key={post.slug} href={blogPath(post.slug)} onClick={() => setOpenDrop(null)}>{post.title}</a>)}
              </div>
            </div>
          </div>
          <button type="button" className="nav-app" onClick={() => setAppModal(true)} aria-label={t("landing.nav.app")}>
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.6 9.48l1.84-3.18c.16-.31.04-.69-.26-.85-.29-.15-.65-.06-.83.22l-1.88 3.24c-2.86-1.21-6.08-1.21-8.94 0L5.65 5.67c-.19-.29-.58-.38-.87-.2-.28.18-.37.54-.22.83L6.4 9.48C3.3 11.25 1.28 14.44 1 18h22c-.28-3.56-2.3-6.75-5.4-8.52zM7 15.25c-.69 0-1.25-.56-1.25-1.25s.56-1.25 1.25-1.25 1.25.56 1.25 1.25-.56 1.25-1.25 1.25zm10 0c-.69 0-1.25-.56-1.25-1.25s.56-1.25 1.25-1.25 1.25.56 1.25 1.25-.56 1.25-1.25 1.25z"/></svg>
            <span>{t("landing.nav.app")}</span>
          </button>
          <span className="nav-auth">
            <a className="btn-login" href={LANDING_LOGIN_HREF} onClick={event => go(event, openLogin)}>{t("landing.nav.login")}</a>
            <a className="cta" href={LANDING_START_HREF} onClick={event => go(event, () => openRegister())}>{t("landing.nav.register")}</a>
          </span>
          <span className="nav-locale"><LocaleSwitch value={locale} onChange={applyLanguage}/></span>
        </nav>
        <button
          type="button"
          aria-label={t("landing.menu.open")}
          aria-controls="landingMobileMenu"
          aria-expanded={menuOpen}
          className="menu"
          onClick={() => setMenuOpen(true)}>☰</button>
      </div>
    </header>
    <main>
      <section className="hero">
        <div className="wrap hero-grid">
          <div className="hero-copy">
            <h1>{t("landing.hero.titleLead")}<em>{t("landing.hero.titleEm")}</em></h1>
            <p className="lead">{t("landing.hero.lead")}</p>
            <div className="hero-actions">
              <form className="agent-prompt" onSubmit={submitPrompt}>
                <textarea
                  ref={promptInput}
                  className="agent-input"
                  name="prompt"
                  rows={2}
                  aria-label={t("landing.hero.promptAria")}
                  placeholder={selectedKindMeta ? t(selectedKindMeta.promptKey) : hintText}
                  autoComplete="off"
                  value={prompt}
                  onChange={event => setPrompt(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}/>
                {(selectedKind || attachedFile) && <div className="agent-chips">
                  {selectedKind && <span className="agent-chip">
                    <span className="agent-chip-ico"><KindIcon id={selectedKind}/></span>
                    <span className="agent-chip-text">{selectedKindMeta ? t(selectedKindMeta.labelKey) : ""}</span>
                    <button type="button" className="agent-chip-x" aria-label={t("landing.hero.kindRemove")} onClick={() => setSelectedKind(null)}>×</button>
                  </span>}
                  {attachedFile && <span className="agent-chip agent-chip-file">
                    <span className="agent-chip-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11.5l-7.8 7.8a5 5 0 0 1-7.1-7.1l8.5-8.5a3.5 3.5 0 0 1 5 5l-8.5 8.4a2 2 0 0 1-2.8-2.8l7.8-7.8"/></svg></span>
                    <span className="agent-chip-text" title={attachedFile.name}>{attachedFile.name}</span>
                    <span className="agent-chip-size">{formatFileSize(attachedFile.size, locale)}</span>
                    <button type="button" className="agent-chip-x" aria-label={t("landing.hero.fileRemove")} onClick={() => { setAttachedFile(null); if (fileInput.current) fileInput.current.value = ""; }}>×</button>
                  </span>}
                </div>}
                <div className="agent-prompt-foot">
                  <div className="agent-prompt-left">
                    <input
                      ref={fileInput}
                      className="agent-file-input"
                      type="file"
                      tabIndex={-1}
                      aria-hidden="true"
                      onChange={event => setAttachedFile(event.target.files?.[0] ?? null)}/>
                    <button type="button" className={"agent-attach" + (attachedFile ? " has-file" : "")} aria-label={t("landing.hero.attach")} title={t("landing.hero.attach")} onClick={() => fileInput.current?.click()}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                    </button>
                  </div>
                  <button className={`agent-send${prompt.trim() ? " is-start" : ""}`} type="submit" disabled={!prompt.trim()} aria-label={t("landing.hero.sendAria")}>{prompt.trim() ? t("landing.hero.sendStart") : "→"}</button>
                </div>
              </form>
              <div className="agent-kinds">
                <button type="button" className="kinds-arrow" aria-label={t("landing.hero.hintsPrev")} disabled={!canPrevKind} onClick={() => scrollKinds(-1)}>‹</button>
                <div className="kinds-track" ref={kindsTrack} onScroll={updateKindArrows}>
                  {KINDS.map(kind => <button
                    key={kind.id}
                    type="button"
                    className={`agent-kind${selectedKind === kind.id ? " is-active" : ""}`}
                    aria-pressed={selectedKind === kind.id}
                    onClick={() => setSelectedKind(kind.id)}>
                    <span className="agent-kind-ico">{selectedKind === kind.id
                      ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
                      : <KindIcon id={kind.id}/>}</span>
                    <span className="agent-kind-label">{t(kind.labelKey)}</span>
                  </button>)}
                </div>
                <button type="button" className="kinds-arrow" aria-label={t("landing.hero.hintsNext")} disabled={!canNextKind} onClick={() => scrollKinds(1)}>›</button>
              </div>
            </div>
          </div>
          <div className="hero-art">
            <img alt={t("landing.hero.artAlt")} src="/landing/hero.webp"/>
            <span className="hero-note"></span>
          </div>
        </div>
      </section>
      <section className="section" id="features">
        <div className="wrap">
          <div className="section-head">
            <div>
              <span className="eyebrow">{t("landing.features.eyebrow")}</span>
              <h2>{t("landing.features.title")}</h2>
            </div>
            <p>{t("landing.features.lead")}</p>
          </div>
          <div className="cards">
            <a className="feature" href="/showcase">
              <img alt="" src="/landing/card-sites.webp"/>
              <div className="feature-copy">
                <h3>{t("landing.feature.sites.title")}</h3>
                <p>{t("landing.feature.sites.text")}</p>
              </div>
            </a>
            <a className="feature" href="/showcase">
              <img alt="" src="/landing/card-games.webp"/>
              <div className="feature-copy">
                <h3>{t("landing.feature.games.title")}</h3>
                <p>{t("landing.feature.games.text")}</p>
              </div>
            </a>
            <a className="feature" href="/showcase">
              <img alt="" src="/landing/card-3d.webp"/>
              <div className="feature-copy">
                <h3>{t("landing.feature.models.title")}</h3>
                <p>{t("landing.feature.models.text")}</p>
              </div>
            </a>
            <a className="feature wide" href="/showcase">
              <picture>
                <source media="(min-width:801px)" srcSet="/landing/card-apps-desk.webp"/>
                <img alt="" src="/landing/card-apps-mob.webp"/>
              </picture>
              <div className="feature-copy">
                <h3>{t("landing.feature.apps.title")}</h3>
                <p>{t("landing.feature.apps.text")}</p>
              </div>
            </a>
          </div>
        </div>
      </section>
      <section className="section" id="workspace">
        <div className="wrap">
          <div className="workspace">
            <div>
              <p>{t("landing.workspace.lead")}</p>
              <div className="checks">
                <span>{t("landing.workspace.check1")}</span>
                <span>{t("landing.workspace.check2")}</span>
                <span>{t("landing.workspace.check3")}</span>
              </div>
            </div>
            <img alt={t("landing.workspace.artAlt")} src="/landing/workspace.webp"/>
          </div>
          <div className="workspace-more">
            <a className="workspace-pill" href="/blog">
              <span className="workspace-pill-dot" aria-hidden="true"/>
              <span>{t("landing.workspace.more")}</span>
              <span className="workspace-pill-arrow" aria-hidden="true">→</span>
            </a>
          </div>
        </div>
      </section>
      <section className="section" id="how-it-works">
        <div className="wrap story">
          <div>
            <span className="eyebrow">{t("landing.how.eyebrow")}</span>
            <h2>{t("landing.how.title")}</h2>
            <p>{t("landing.how.lead")}</p>
          </div>
          <div className="steps">
            <article className="step">
              <div className="ico">✦</div>
              <h3>{t("landing.step1.title")}</h3>
              <p>{t("landing.step1.text")}</p>
            </article>
            <article className="step">
              <div className="ico">⌘</div>
              <h3>{t("landing.step2.title")}</h3>
              <p>{t("landing.step2.text")}</p>
            </article>
            <article className="step">
              <div className="ico">↗</div>
              <h3>{t("landing.step3.title")}</h3>
              <p>{t("landing.step3.text")}</p>
            </article>
          </div>
        </div>
      </section>
      <section className="final">
        <div className="wrap">
          <div className="final-inner">
            <div>
              <span className="eyebrow">{t("landing.final.eyebrow")}</span>
              <h2>{t("landing.final.title")}</h2>
              <p>{t("landing.final.lead")}</p>
            </div>
            <a className="cta" href={LANDING_START_HREF} onClick={event => go(event, () => openRegister())}>{t("landing.final.cta")} <span>→</span></a>
          </div>
        </div>
      </section>
      <section className="section lp-branches" aria-label="Направления NestDev">
        <div className="wrap">
          <div className="section-head">
            <div>
              <span className="eyebrow">С чего начать</span>
              <h2>Два направления NestDev</h2>
            </div>
            <p>Выберите свою задачу: создать сайт без кода или разработать приложение с ИИ-агентом.</p>
          </div>
          <div className="lp-branch-grid">
            <article className="lp-branch">
              <h3>Для разработчиков</h3>
              <p>Облачная IDE, ИИ-агент и вайб-кодинг — от промпта до публикации.</p>
              <div className="lp-branch-links">
                {DEVELOPER_LANDING_PAGES.map(page => <a key={page.path} href={page.path}>{page.crumb}</a>)}
              </div>
            </article>
            <article className="lp-branch">
              <h3>Для новичка и бизнеса</h3>
              <p>Сайт, лендинг или интернет-магазин по текстовому описанию на русском языке.</p>
              <div className="lp-branch-links">
                {BEGINNER_LANDING_PAGES.map(page => <a key={page.path} href={page.path}>{page.crumb}</a>)}
              </div>
            </article>
          </div>
        </div>
      </section>
      {latestPosts.length > 0 && <section className="section lp-posts" id="blog" aria-label="Статьи блога NestDev">
        <div className="wrap">
          <div className="section-head">
            <div>
              <span className="eyebrow">Блог</span>
              <h2>Свежие статьи</h2>
            </div>
            <p>Как устроена платформа и как создать сайт с ИИ: короткие руководства без лишних терминов.</p>
          </div>
          <div className="lp-post-grid">
            {latestPosts.map(post => <a className="lp-post-card" key={post.slug} href={blogPath(post.slug)}>
              <img src={post.cover} width="1392" height="752" alt="" loading="lazy"/>
              <span className="lp-post-body">
                <span className="lp-post-tag">{post.tag}</span>
                <strong>{post.title}</strong>
                <span className="lp-post-more">Читать <span aria-hidden="true">→</span></span>
              </span>
            </a>)}
          </div>
          <p className="lp-posts-all"><a href={blogPath()}>Все статьи блога <span aria-hidden="true">→</span></a></p>
        </div>
      </section>}
      {locale === "ru" && <section className="section" id="faq" aria-label="Частые вопросы о NestDev">
        <div className="wrap">
          <div className="section-head">
            <div>
              <span className="eyebrow">Частые вопросы</span>
              <h2>Что можно создать в NestDev</h2>
            </div>
            <p>Коротко о платформе: сайты, лендинги и приложения с ИИ-агентом.</p>
          </div>
          <div className="lp-faq">
            {HOME_FAQ.map(item => <details className="lp-faq-item" key={item.question}>
              <summary><h3>{item.question}</h3></summary>
              <p>{item.answer}</p>
            </details>)}
          </div>
        </div>
      </section>}
    </main>
    <footer>
      <div className="wrap foot">
        <a className="brand" href="#top">
          <img alt="NESTDEV" className="brand-logo footer-logo" src="/landing/nestdev-logo.webp"/>
        </a>
        <span>© 2026 NestDev</span>
      </div>
    </footer>
    {appModal && <div className="app-modal" role="dialog" aria-modal="true" aria-labelledby="appModalTitle" onClick={event => { if (event.target === event.currentTarget) setAppModal(false); }}>
      <div className="app-modal-card">
        <button type="button" className="auth-modal-close" aria-label={t("landing.app.confirmNo")} onClick={() => setAppModal(false)}>×</button>
        <span className="app-modal-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M17.6 9.48l1.84-3.18c.16-.31.04-.69-.26-.85-.29-.15-.65-.06-.83.22l-1.88 3.24c-2.86-1.21-6.08-1.21-8.94 0L5.65 5.67c-.19-.29-.58-.38-.87-.2-.28.18-.37.54-.22.83L6.4 9.48C3.3 11.25 1.28 14.44 1 18h22c-.28-3.56-2.3-6.75-5.4-8.52zM7 15.25c-.69 0-1.25-.56-1.25-1.25s.56-1.25 1.25-1.25 1.25.56 1.25 1.25-.56 1.25-1.25 1.25zm10 0c-.69 0-1.25-.56-1.25-1.25s.56-1.25 1.25-1.25 1.25.56 1.25 1.25-.56 1.25-1.25 1.25z"/></svg></span>
        <h2 id="appModalTitle">{t("landing.app.confirmTitle")}</h2>
        <p>{t("landing.app.confirmText")}</p>
        <div className="app-modal-actions">
          <button type="button" className="cta" onClick={confirmAppDownload}>{t("landing.app.confirmYes")}</button>
          <button type="button" className="btn-login" onClick={() => setAppModal(false)}>{t("landing.app.confirmNo")}</button>
        </div>
      </div>
    </div>}
    {authRequest && <AuthModal
      initialMode={authRequest.mode}
      promptReady={authRequest.promptReady}
      notice={authRequest.notice}
      verifyToken={authRequest.verifyToken}
      resetToken={authRequest.resetToken}
      onClose={() => setAuthRequest(null)}
      onAuthenticated={() => { setAuthRequest(null); onAuthenticated(); }}/>} 
    <div
      className={"mobile-menu" + (menuOpen ? " open" : "")}
      id="landingMobileMenu"
      aria-hidden={menuOpen ? "false" : "true"}>
      <div className="menu-head">
        <img alt="NESTDEV" className="brand-logo menu-logo" src="/landing/nestdev-logo.webp"/>
        <button type="button" aria-label={t("landing.menu.close")} className="close" onClick={closeMenu}>×</button>
      </div>
      <div className="menu-links">
        <div className={"menu-group" + (openMenuGroup === "developers" ? " open" : "")}>
          <button type="button" className="menu-group-title" aria-expanded={openMenuGroup === "developers"} onClick={() => toggleMenuGroup("developers")}>
            <span>{t("landing.nav.developers")}</span>
            <svg className="menu-group-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
          </button>
          {openMenuGroup === "developers" && <div className="menu-group-list">
            {developerPages.map(page => <a key={page.path} href={page.path} onClick={closeMenu}>{page.crumb}</a>)}
          </div>}
        </div>
        <div className={"menu-group" + (openMenuGroup === "beginners" ? " open" : "")}>
          <button type="button" className="menu-group-title" aria-expanded={openMenuGroup === "beginners"} onClick={() => toggleMenuGroup("beginners")}>
            <span>{t("landing.nav.beginners").replace(/\n/g, " ")}</span>
            <svg className="menu-group-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
          </button>
          {openMenuGroup === "beginners" && <div className="menu-group-list">
            {beginnerPages.map(page => <a key={page.path} href={page.path} onClick={closeMenu}>{page.crumb}</a>)}
          </div>}
        </div>
        <div className={"menu-group" + (openMenuGroup === "blog" ? " open" : "")}>
          <button type="button" className="menu-group-title" aria-expanded={openMenuGroup === "blog"} onClick={() => toggleMenuGroup("blog")}>
            <span>{t("landing.nav.blog")}</span>
            <svg className="menu-group-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
          </button>
          {openMenuGroup === "blog" && <div className="menu-group-list">
            {allPosts.map(post => <a key={post.slug} href={blogPath(post.slug)} onClick={closeMenu}>{post.title}</a>)}
            <a href={blogPath()} onClick={closeMenu}>{t("landing.nav.blog")} →</a>
          </div>}
        </div>
        <button type="button" className="nav-app" onClick={() => { closeMenu(); setAppModal(true); }} aria-label={t("landing.nav.app")}>
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.6 9.48l1.84-3.18c.16-.31.04-.69-.26-.85-.29-.15-.65-.06-.83.22l-1.88 3.24c-2.86-1.21-6.08-1.21-8.94 0L5.65 5.67c-.19-.29-.58-.38-.87-.2-.28.18-.37.54-.22.83L6.4 9.48C3.3 11.25 1.28 14.44 1 18h22c-.28-3.56-2.3-6.75-5.4-8.52zM7 15.25c-.69 0-1.25-.56-1.25-1.25s.56-1.25 1.25-1.25 1.25.56 1.25 1.25-.56 1.25-1.25 1.25zm10 0c-.69 0-1.25-.56-1.25-1.25s.56-1.25 1.25-1.25 1.25.56 1.25 1.25-.56 1.25-1.25 1.25z"/></svg>
          <span>{t("landing.nav.app")}</span>
        </button>
        <div className="menu-locale"><LocaleSwitch value={locale} onChange={applyLanguage}/></div>
        <div className="menu-auth">
          <a className="btn-login" href={LANDING_LOGIN_HREF} onClick={event => go(event, openLogin)}>{t("landing.nav.login")}</a>
          <a className="cta" href={LANDING_START_HREF} onClick={event => go(event, () => openRegister())}>{t("landing.nav.register")} <span>→</span></a>
        </div>
      </div>
    </div>
  </div>;
}
