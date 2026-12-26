import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Copy, RefreshCw } from "lucide-react";
import { BrandWordmark } from "../../components/BrandWordmark";
import { PublicFooter } from "../../components/PublicFooter";
import { SELLER } from "../../lib/legal";
import { applyDocumentMeta } from "../../site/document-meta";
import { pageMeta } from "../../site/routes";
import { openCookieSettings } from "../legal/CookieConsent";
import { STATUS_PATH } from "./status";
import {
  formatLatency,
  historyBars,
  overallLevel,
  parseHistory,
  trimHistory,
  uptimePercent,
  type ProbeResult,
  type StatusCheck,
  type StatusLevel,
} from "./status-model";

const CHECK_INTERVAL_MS = 30_000;
const PROBE_TIMEOUT_MS = 8_000;
const HISTORY_KEY = "nestdev.status.history.v1";

type Probe = ProbeResult & { build?: string };

async function probe(url: string): Promise<Probe> {
  const started = performance.now();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(url, { cache: "no-store", credentials: "omit", signal: controller.signal });
    let data: unknown = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    const payload = (data ?? {}) as { ok?: unknown; build?: unknown };
    const ms = Math.round(performance.now() - started);
    return {
      ok: response.ok && payload.ok === true,
      ms,
      ...(typeof payload.build === "string" ? { build: payload.build.slice(0, 7) } : {}),
    };
  } catch {
    return { ok: false, ms: null };
  } finally {
    window.clearTimeout(timer);
  }
}

function levelText(level: StatusLevel): string {
  if (level === "ok") return "Работает";
  if (level === "degraded") return "Есть проблемы";
  if (level === "down") return "Недоступно";
  return "Проверка…";
}

function percentText(value: number | null): string {
  if (value === null) return "—";
  return String(value).replace(".", ",") + " %";
}

function utcTime(value: number | null): string {
  if (value === null) return "…";
  return new Date(value).toISOString().slice(11, 19) + " UTC";
}

/**
 * Публичная страница статуса: раз в 30 секунд проверяет `GET /api/health` (панель и API) и
 * `GET /api/ready` (хранилище и песочница). Последние проверки этого браузера хранятся локально
 * и показывают задержку, доступность за сутки и столбики по часам. Общей истории инцидентов
 * на странице нет: она не выдумывается из одного браузера.
 */
export function StatusPage() {
  const [health, setHealth] = useState<ProbeResult | null>(null);
  const [ready, setReady] = useState<ProbeResult | null>(null);
  const [build, setBuild] = useState("");
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [history, setHistory] = useState<StatusCheck[]>([]);
  const [copyState, setCopyState] = useState<"idle" | "done" | "failed">("idle");
  const historyRef = useRef<StatusCheck[]>([]);

  const check = useCallback(async () => {
    const [healthResult, readyResult] = await Promise.all([probe("/api/health"), probe("/api/ready")]);
    const at = Date.now();
    setHealth(healthResult);
    setReady(readyResult);
    setBuild(healthResult.build ?? readyResult.build ?? "");
    setCheckedAt(at);
    const next = trimHistory([
      ...historyRef.current,
      { at, health: { ok: healthResult.ok, ms: healthResult.ms }, ready: { ok: readyResult.ok, ms: readyResult.ms } },
    ], at);
    historyRef.current = next;
    setHistory(next);
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    } catch {
      // Приватный режим или переполненное хранилище: история просто не сохранится между визитами.
    }
  }, []);

  useEffect(() => {
    const meta = pageMeta(STATUS_PATH);
    if (meta) applyDocumentMeta(meta);
    try {
      const stored = parseHistory(window.localStorage.getItem(HISTORY_KEY));
      historyRef.current = stored;
      setHistory(stored);
    } catch {
      historyRef.current = [];
    }
    void check();
    const timer = window.setInterval(() => void check(), CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [check]);

  function refresh() {
    setHealth(null);
    setReady(null);
    void check();
  }

  const overall = overallLevel(health, ready);
  const title = overall === "ok" ? "Все системы работают"
    : overall === "degraded" ? "Панель работает, часть сервисов недоступна"
      : overall === "down" ? "Сервис недоступен"
        : "Проверяем состояние…";
  const detail = overall === "ok"
    ? "Панель, API, хранилище и среда выполнения отвечают на запросы."
    : overall === "degraded"
      ? "Панель и API отвечают, но хранилище или среда выполнения не готовы. Запуск агента и предпросмотр могут не работать."
      : overall === "down"
        ? "Сервер не ответил на проверку. Обновите страницу через минуту или напишите в поддержку."
        : "Идёт проверка доступности сервера.";
  const checked = checkedAt;
  const bars = historyBars(history, checked ?? Date.now());
  const components: Array<{
    id: string;
    name: string;
    description: string;
    endpoint: string;
    result: ProbeResult | null;
    uptime: number | null;
  }> = [
    {
      id: "health",
      name: "Панель и API",
      description: "Вход, проекты, чат с агентом и запросы панели.",
      endpoint: "/api/health",
      result: health,
      uptime: uptimePercent(history, "health"),
    },
    {
      id: "ready",
      name: "Хранилище и песочница",
      description: "База данных, контейнеры выполнения и монтирование файлов проекта.",
      endpoint: "/api/ready",
      result: ready,
      uptime: uptimePercent(history, "ready"),
    },
  ];

  async function copyDiagnostics() {
    const lines = [
      "Статус NestDev: " + title,
      "Проверка: " + (checkedAt === null ? "—" : new Date(checkedAt).toISOString().slice(0, 19).replace("T", " ") + " UTC"),
      "Сборка: " + (build || "—"),
      ...components.map(item => item.name + ": " + levelText(item.result ? (item.result.ok ? "ok" : "down") : "checking") + ", " + formatLatency(item.result?.ms ?? null)),
      "Страница: https://nestdev.ru/status",
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopyState("done");
    } catch {
      setCopyState("failed");
    }
    window.setTimeout(() => setCopyState("idle"), 2000);
  }

  const mailBody = "Опишите, что не работало, и укажите время проверки: "
    + (checkedAt === null ? "—" : new Date(checkedAt).toISOString().slice(0, 19).replace("T", " ") + " UTC")
    + ". Сборка: " + (build || "—") + ".";
  const mailHref = "mailto:" + SELLER.email + "?subject=" + encodeURIComponent("Проблема с доступом к NestDev") + "&body=" + encodeURIComponent(mailBody);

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
        <h1>Статус сервиса</h1>
      </section>

      <div className="status-card" data-state={overall} role="status" aria-live="polite">
        <span className="status-dot" aria-hidden="true"/>
        <div className="status-card-text">
          <strong>{title}</strong>
          <p>{detail}</p>
        </div>
        <button type="button" className="ghost-button status-refresh" onClick={refresh} disabled={overall === "checking"}>
          <RefreshCw size={12}/> Проверить
        </button>
      </div>
      <div className="status-meta">
        <span>Проверка: {utcTime(checkedAt)}</span>
        {build && <span>Сборка: {build}</span>}
        <span>Автопроверка каждые 30 секунд</span>
        <button type="button" className="status-copy" onClick={() => void copyDiagnostics()}>
          {copyState === "done" ? <Check size={11}/> : <Copy size={11}/>}
          {copyState === "done" ? "Скопировано" : copyState === "failed" ? "Не удалось скопировать" : "Скопировать для поддержки"}
        </button>
      </div>

      <section className="status-section" aria-label="Компоненты сервиса">
        <h2>Компоненты</h2>
        <div className="status-components">
          {components.map(item => {
            const level: StatusLevel = item.result ? (item.result.ok ? "ok" : "down") : "checking";
            return <article key={item.id} className="status-component" data-state={level}>
              <div className="status-component-head">
                <span className="status-dot" aria-hidden="true"/>
                <strong>{item.name}</strong>
                <span className="status-badge">{levelText(level)}</span>
              </div>
              <p>{item.description}</p>
              <div className="status-component-metrics">
                <span>Адрес: <code>{item.endpoint}</code></span>
                <span>Ответ: {formatLatency(item.result?.ms ?? null)}</span>
                <span>За сутки (этот браузер): {percentText(item.uptime)}</span>
              </div>
            </article>;
          })}
        </div>
      </section>

      <section className="status-section" aria-label="История проверок">
        <div className="status-history-head">
          <h2>Последние 24 часа</h2>
          <span className="status-history-note">По проверкам этого браузера, время UTC</span>
        </div>
        <div className="status-history" role="img" aria-label="История проверок по часам за последние 24 часа">
          {bars.map(bar => {
            const from = new Date(bar.from).toISOString().slice(11, 13);
            const label = bar.state === "ok" ? "работает" : bar.state === "degraded" ? "есть проблемы" : bar.state === "down" ? "сбой" : "не проверялось";
            return <span key={bar.from} className="status-bar" data-state={bar.state} title={from + ":00 UTC — " + label}/>;
          })}
        </div>
        <div className="status-legend">
          <span><i data-state="ok"/> работает</span>
          <span><i data-state="degraded"/> есть проблемы</span>
          <span><i data-state="down"/> сбой</span>
          <span><i data-state="none"/> не проверялось</span>
        </div>
      </section>

      <div className="legal-doc-body status-body">
        <section className="legal-section">
          <h2>Если сервис недоступен</h2>
          <ul>
            <li>обновите страницу через 1–2 минуты;</li>
            <li>проверьте соединение с интернетом и отключите VPN, если он используется;</li>
            <li>напишите на <a href={mailHref}>{SELLER.email}</a> и укажите время проверки и что не работало — кнопка «Скопировать для поддержки» выше подготовит эти данные.</li>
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
