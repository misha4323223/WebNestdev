import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { ArrowLeft, ArrowUpRight, Check, Cookie, FileText, Printer, ShieldCheck } from "lucide-react";
import { BrandWordmark } from "../../components/BrandWordmark";
import { PublicFooter } from "../../components/PublicFooter";
import {
  LEGAL_DOCS,
  LEGAL_FOOTER_LINKS,
  REQUISITE_HINTS,
  SITE,
  SELLER,
  legalDoc,
  legalDocFromPath,
  legalPath,
  requisite,
  type LegalDocId,
} from "../../lib/legal";
import { LEGAL_CONTENT, type LegalBlock } from "./legal-docs";
import { AbuseComplaintForm } from "./AbuseComplaintForm";
import { openCookieSettings } from "./CookieConsent";
import { applyDocumentMeta } from "../../site/document-meta";
import { pageMeta } from "../../site/routes";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { MessageKey } from "../../lib/i18n/messages";

const GROUP_KEYS: Record<string, MessageKey> = {
  "Договор": "legal.group.contract",
  "Правила": "legal.group.rules",
  "Данные": "legal.group.data",
  "Оплата": "legal.group.payments",
  "Согласия": "legal.group.consents",
  "Сведения": "legal.group.info",
};

/**
 * Юридические страницы живут по обычным адресам (`/legal/offer` и т. д.), а не внутри приложения:
 * их нужно открыть без входа, отправить ссылкой в платёжный сервис и распечатать. Сервер отдаёт
 * на любой такой адрес тот же документ панели, поэтому перезагрузка и прямая ссылка работают.
 *
 * Переходы внутри раздела сделаны без полной перезагрузки: pushState обновляет адрес, и страница
 * не теряет место прокрутки при чтении.
 */
export function LegalScreen({ path: initialPath }: { path?: string } = {}) {
  const { t } = useI18n();
  // `path` передаёт серверный рендер сборки: в Node нет `window`, а данные документа те же.
  const [path, setPath] = useState(() => initialPath ?? window.location.pathname);
  const docId = legalDocFromPath(path);

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    // Заголовок и описание — из общей карты страниц: они уже стоят в готовом HTML,
    // а переход между документами обновляет их без перезагрузки.
    const meta = pageMeta(path) ?? pageMeta("/legal");
    if (meta) applyDocumentMeta(meta);
  }, [path]);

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

  return <div className="legal-shell">
    <header className="legal-top">
      <a className="legal-brand" {...linkProps("/legal")} aria-label={t("legal.brandAria")}>
        <BrandWordmark/>
        <span className="legal-brand-sep">/</span>
        <span className="legal-brand-section">{t("legal.brandSection")}</span>
      </a>
      <div className="legal-top-actions">
        <button type="button" className="ghost-button legal-print" onClick={() => window.print()} title={t("legal.printTitle")}>
          <Printer size={13}/> <span>{t("legal.print")}</span>
        </button>
        <a className="ghost-button legal-back" href="/">
          <ArrowLeft size={13}/> <span>{t("legal.backToApp")}</span>
        </a>
      </div>
    </header>

    <main className="legal-main" id="legal-content">
      {docId ? <LegalDocumentView
        docId={docId}
        linkProps={linkProps}
        onCookieSettings={openCookieSettings}
      /> : <LegalHub linkProps={linkProps} />}
    </main>

    <footer className="legal-footer">
      <PublicFooter linkTo={linkProps} onCookieSettings={openCookieSettings}/>
    </footer>
  </div>;
}

function LegalHub({ linkProps }: { linkProps: (to: string) => { href: string; onClick: (event: MouseEvent<HTMLAnchorElement>) => void } }) {
  const { t } = useI18n();
  const groups = useMemo(() => {
    const order = ["Договор", "Правила", "Данные", "Оплата", "Согласия", "Сведения"] as const;
    return order
      .map(group => ({ group, docs: LEGAL_DOCS.filter(doc => doc.group === group) }))
      .filter(entry => entry.docs.length > 0);
  }, []);
  const pending = [
    requisite(SELLER.fullName, REQUISITE_HINTS.fullName),
    requisite(SELLER.city, REQUISITE_HINTS.city),
  ].filter(item => item.pending);

  return <>
    <section className="legal-hero">
      <span className="eyebrow">{t("legal.hub.eyebrow")}</span>
      <h1>{t("legal.hub.title")}</h1>
      <p>{t("legal.hub.lead")}</p>
    </section>

    <div className="legal-groups">
      {groups.map(({ group, docs }) => <section className="legal-group" key={group}>
        <h2>{t(GROUP_KEYS[group])}</h2>
        <div className="legal-cards">
          {docs.map(doc => <a className="legal-card" key={doc.id} {...linkProps(legalPath(doc.id))}>
            <span className="legal-card-icon" aria-hidden="true">{doc.group === "Данные" ? <ShieldCheck size={15}/> : <FileText size={15}/>}</span>
            <span className="legal-card-text">
              <strong>{doc.title}</strong>
              <small>{doc.summary}</small>
            </span>
            <ArrowUpRight size={14} className="legal-card-arrow"/>
          </a>)}
        </div>
      </section>)}
    </div>

    <section className="legal-summary">
      <div>
        <span className="eyebrow">{t("legal.seller.eyebrow")}</span>
        <h2>{SELLER.status}</h2>
        <p>{t("legal.seller.innPrefix", { inn: SELLER.inn })}<a href={"mailto:" + SELLER.email}>{SELLER.email}</a>, <a href={"tel:" + SELLER.phoneHref}>{SELLER.phone}</a>{t("legal.seller.innSuffix")}</p>
      </div>
      <a className="legal-summary-link" {...linkProps(legalPath("contacts"))}>{t("legal.requisitesLink")} <ArrowUpRight size={13}/></a>
    </section>

    {pending.length > 0 && <p className="legal-pending-note">{pending.length === 1
      ? t("legal.pendingOne", { field: pending[0].text })
      : t("legal.pendingMany", { fields: pending.map(item => item.text).join(", ") })}</p>}
  </>;
}

function LegalDocumentView({ docId, linkProps, onCookieSettings }: {
  docId: LegalDocId;
  linkProps: (to: string) => { href: string; onClick: (event: MouseEvent<HTMLAnchorElement>) => void };
  onCookieSettings: () => void;
}) {
  const { t } = useI18n();
  const doc = LEGAL_CONTENT[docId];
  const meta = legalDoc(docId);
  const otherDocs = LEGAL_FOOTER_LINKS.filter(id => id !== docId);

  return <div className="legal-doc-layout">
    <article className="legal-doc">
      <nav className="legal-crumbs" aria-label={t("legal.crumbsAria")}>
        <a {...linkProps("/legal")}>{t("legal.crumbsRoot")}</a>
        <span>/</span>
        <span>{meta.short}</span>
      </nav>

      <header className="legal-doc-head">
        <span className="eyebrow">{meta.group.toUpperCase()}</span>
        <h1>{meta.title}</h1>
        <div className="legal-doc-meta">
          <span>{t("legal.edition", { version: SITE.version })}</span>
          <span>{t("legal.updated", { date: meta.updated ?? SITE.updated })}</span>
          <span>{t("legal.effective")}</span>
        </div>
        <p className="legal-doc-lead">{doc.lead}</p>
      </header>

      <details className="legal-toc-mobile">
        <summary>{t("legal.toc")}</summary>
        <ol>{doc.sections.map((section, index) => <li key={section.title}><a href={"#sec-" + (index + 1)}>{section.title}</a></li>)}</ol>
      </details>

      <div className="legal-doc-body">
        {doc.sections.map((section, index) => <section className="legal-section" id={"sec-" + (index + 1)} key={section.title}>
          <h2>{section.title}</h2>
          {section.blocks.map((block, blockIndex) => <LegalBlockView key={blockIndex} block={block} onCookieSettings={onCookieSettings}/>)}
        </section>)}
      </div>

      {docId === "abuse" && <AbuseComplaintForm/>}

      <div className="legal-doc-foot">
        <div>
          <strong>{t("legal.help.title")}</strong>
          <span>{t("legal.help.textPrefix")}<a href={"mailto:" + SELLER.email}>{SELLER.email}</a>{t("legal.help.textSuffix")}</span>
        </div>
        <button type="button" className="ghost-button" onClick={() => window.print()}><Printer size={13}/> {t("legal.print")}</button>
      </div>

      <nav className="legal-other" aria-label={t("legal.otherAria")}>
        <span className="eyebrow">{t("legal.alsoSee")}</span>
        <div>
          {otherDocs.map(id => <a key={id} {...linkProps(legalPath(id))}>{legalDoc(id).short}</a>)}
          <button type="button" className="legal-other-cookie" onClick={onCookieSettings}><Cookie size={11}/> {t("legal.cookieSettings")}</button>
        </div>
      </nav>
    </article>

    <aside className="legal-side" aria-label={t("legal.sideAria")}>
      <div className="legal-side-inner">
        <span className="eyebrow">{t("legal.sideEyebrow")}</span>
        <ol>{doc.sections.map((section, index) => <li key={section.title}><a href={"#sec-" + (index + 1)}>{section.title}</a></li>)}</ol>
        <div className="legal-side-doc">
          <strong>{meta.title}</strong>
          <span>{meta.updated ?? SITE.updated}</span>
        </div>
      </div>
    </aside>
  </div>;
}

function LegalBlockView({ block, onCookieSettings }: { block: LegalBlock; onCookieSettings: () => void }) {
  if (typeof block === "string") return <p>{block}</p>;
  if ("list" in block) return <ul>{block.list.map(item => <li key={item}>{item}</li>)}</ul>;
  if ("table" in block) return <div className="legal-table-wrap">
    <table>
      <thead><tr>{block.table.head.map(cell => <th key={cell}>{cell}</th>)}</tr></thead>
      <tbody>{block.table.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => cellIndex === 0
        ? <th key={cellIndex} scope="row">{cell}</th>
        : <td key={cellIndex}>{cell}</td>)}</tr>)}</tbody>
    </table>
  </div>;
  if ("note" in block) return <p className="legal-note">{block.note}</p>;
  return <Requisites onCookieSettings={onCookieSettings}/>;
}

function Requisites({ onCookieSettings }: { onCookieSettings: () => void }) {
  const { t } = useI18n();
  const fullName = requisite(SELLER.fullName, REQUISITE_HINTS.fullName);
  const city = requisite(SELLER.city, REQUISITE_HINTS.city);

  return <div className="legal-requisites">
    <dl>
      <div><dt>{t("legal.req.seller")}</dt><dd>{SELLER.status}</dd></div>
      <div><dt>{t("legal.req.name")}</dt><dd>{fullName.pending ? <Pending text={fullName.text}/> : fullName.text}</dd></div>
      <div><dt>{t("legal.req.inn")}</dt><dd className="legal-mono">{SELLER.inn}</dd></div>
      <div><dt>{t("legal.req.city")}</dt><dd>{city.pending ? <Pending text={city.text}/> : city.text}</dd></div>
      <div><dt>{t("legal.req.email")}</dt><dd><a href={"mailto:" + SELLER.email}>{SELLER.email}</a></dd></div>
      <div><dt>{t("legal.req.phone")}</dt><dd><a href={"tel:" + SELLER.phoneHref}>{SELLER.phone}</a></dd></div>
      <div><dt>{t("legal.req.hours")}</dt><dd>{SELLER.supportHours}</dd></div>
      <div><dt>{t("legal.req.site")}</dt><dd><a href={SELLER.site} target="_blank" rel="noopener noreferrer">nestdev.ru <ArrowUpRight size={11}/></a></dd></div>
    </dl>
    <div className="legal-requisites-foot">
      <span><Check size={11}/> {t("legal.req.remote")}</span>
      <button type="button" onClick={onCookieSettings}><Cookie size={11}/> {t("legal.cookieSettings")}</button>
    </div>
  </div>;
}

function Pending({ text }: { text: string }) {
  const { t } = useI18n();
  return <span className="legal-pending" title={t("legal.pendingTitle")}>{text}</span>;
}
