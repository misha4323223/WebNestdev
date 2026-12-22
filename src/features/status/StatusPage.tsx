import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { BrandWordmark } from "../../components/BrandWordmark";
import { PublicFooter } from "../../components/PublicFooter";
import { SELLER } from "../../lib/legal";
import { applyDocumentMeta } from "../../site/document-meta";
import { pageMeta } from "../../site/routes";
import { openCookieSettings } from "../legal/CookieConsent";
import { STATUS_PATH } from "./status";

type HealthState = "checking" | "ok" | "down";

const CHECK_INTERVAL_MS = 30_000;

/**
 * Публичная страница статуса: раз в 30 секунд проверяет `GET /api/health` и показывает,
 * отвечает ли панель и API. Состояние сайтов пользователей страница не проверяет: их отдаёт
 * отдельный веб-сервер, поэтому здесь об этом честно сказано.
 */
export function StatusPage() {
  const [state, setState] = useState<HealthState>("checking");
  const [build, setBuild] = useState("");
  const [checkedAt, setCheckedAt] = useState("");

  const check = useCallback(async () => {
    try {
      const response = await fetch("/api/health", { cache: "no-store", credentials: "omit" });
      const data = await response.json().catch(() => ({})) as { ok?: unknown; build?: unknown };
      setState(response.ok && data.ok === true ? "ok" : "down");
      setBuild(typeof data.build === "string" ? data.build.slice(0, 7) : "");
    } catch {
      setState("down");
      setBuild("");
    }
    setCheckedAt(new Date().toISOString().slice(11, 19));
  }, []);

  useEffect(() => {
    const meta = pageMeta(STATUS_PATH);
    if (meta) applyDocumentMeta(meta);
    void check();
    const timer = window.setInterval(() => void check(), CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [check]);

  function refresh() {
    setState("checking");
    void check();
  }

  const title = state === "ok" ? "Сервис работает" : state === "down" ? "Сервис недоступен" : "Проверяем состояние…";
  const detail = state === "ok"
    ? "Панель и API отвечают на запросы."
    : state === "down"
      ? "Сервер не ответил на проверку. Обновите страницу через минуту или напишите в поддержку."
      : "Идёт проверка доступности сервера.";

  return <div className="legal-shell">
    <header className="legal-top">
      <a className="legal-brand" href="/" aria-label="NestDev">
        <BrandWordmark/>
        <span className="legal-brand-sep">/</span>
        <span className="legal-brand-section">Статус сервиса</span>
      </a>
      <div className="legal-top-actions">
        <a className="ghost-button legal-back" href="/">
          <ArrowLeft size={13}/> <span>В приложение</span>
        </a>
      </div>
    </header>

    <main className="legal-main" id="status-content">
      <section className="legal-hero">
        <span className="eyebrow">СТАТУС СЕРВИСА</span>
        <h1>Статус сервиса</h1>
        <p>Текущее состояние панели и API NestDev. Страница сама проверяет сервер каждые 30 секунд.</p>
      </section>

      <div className="status-card" data-state={state} role="status" aria-live="polite">
        <span className="status-dot" aria-hidden="true"/>
        <div className="status-card-text">
          <strong>{title}</strong>
          <p>{detail}</p>
        </div>
        <button type="button" className="ghost-button status-refresh" onClick={refresh} disabled={state === "checking"}>
          <RefreshCw size={12}/> Проверить
        </button>
      </div>
      <div className="status-meta">
        <span>Проверка: {state === "checking" ? "…" : checkedAt + " UTC"}</span>
        {build && <span>Сборка: {build}</span>}
      </div>

      <div className="legal-doc-body status-body">
        <section className="legal-section">
          <h2>Что проверяется</h2>
          <p>Доступность панели и API по адресу <code>/api/health</code>. Опубликованные сайты на поддоменах и собственных доменах отдаёт отдельный веб-сервер. Если сайт не открывается, а панель работает, напишите в поддержку и укажите адрес сайта.</p>
        </section>
        <section className="legal-section">
          <h2>Если сервис недоступен</h2>
          <ul>
            <li>обновите страницу через 1–2 минуты;</li>
            <li>проверьте соединение с интернетом и отключите VPN, если он используется;</li>
            <li>напишите на <a href={"mailto:" + SELLER.email}>{SELLER.email}</a> и укажите время проверки и что не работало.</li>
          </ul>
        </section>
        <section className="legal-section">
          <h2>Документы</h2>
          <ul>
            <li><a href="/legal/publishing">Условия публикации</a></li>
            <li><a href="/legal/security">Безопасность платформы</a></li>
            <li><a href="/legal/contacts">Реквизиты и контакты</a></li>
          </ul>
        </section>
      </div>
    </main>

    <footer className="legal-footer">
      <PublicFooter onCookieSettings={openCookieSettings}/>
    </footer>
  </div>;
}
