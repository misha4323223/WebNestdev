import { useEffect, useState } from "react";
import {
  AlertTriangle, ArrowUpRight, CheckCircle2, FileCheck2, Globe2, Info,
  Loader2, RefreshCw, Search, ShieldAlert, ShieldCheck,
} from "lucide-react";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import {
  runHostingSeoAudit, updateHostingSeo,
  type HostingRoutingMode, type HostingTrailingSlash, type HostingSeoAudit, type HostingSeoView, type SeoAuditIssue,
} from "../../lib/hosting-api";

const MODES: HostingRoutingMode[] = ["auto", "static", "spa", "hybrid"];

const MODE_LABELS: Record<HostingRoutingMode, MessageKey> = {
  auto: "seo.mode.auto",
  static: "seo.mode.static",
  spa: "seo.mode.spa",
  hybrid: "seo.mode.hybrid",
};

const MODE_HINTS: Record<HostingRoutingMode, MessageKey> = {
  auto: "seo.mode.autoHint",
  static: "seo.mode.staticHint",
  spa: "seo.mode.spaHint",
  hybrid: "seo.mode.hybridHint",
};

const SLASHES: HostingTrailingSlash[] = ["always", "never", "ignore"];

const SLASH_LABELS: Record<HostingTrailingSlash, MessageKey> = {
  always: "seo.slash.always",
  never: "seo.slash.never",
  ignore: "seo.slash.ignore",
};

const SLASH_HINTS: Record<HostingTrailingSlash, MessageKey> = {
  always: "seo.slash.alwaysHint",
  never: "seo.slash.neverHint",
  ignore: "seo.slash.ignoreHint",
};

const SOURCE_KEYS: Record<HostingSeoView["sitemapSource"], MessageKey> = {
  user: "seo.source.user",
  generated: "seo.source.generated",
  missing: "seo.source.missing",
};

const LEVEL_KEYS: Record<SeoAuditIssue["level"], MessageKey> = {
  critical: "seo.level.critical",
  warning: "seo.level.warning",
  info: "seo.level.info",
};

const AUDIT_DATE_OPTIONS: Intl.DateTimeFormatOptions = { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" };

function levelIcon(level: SeoAuditIssue["level"]) {
  if (level === "critical") return <ShieldAlert size={13}/>;
  if (level === "warning") return <AlertTriangle size={13}/>;
  return <Info size={13}/>;
}

function levelClass(level: SeoAuditIssue["level"]) {
  if (level === "critical") return "critical";
  if (level === "warning") return "warning";
  return "info";
}

function AuditList({ audit }: { audit: HostingSeoAudit }) {
  const { t } = useI18n();
  const groups: Array<SeoAuditIssue["level"]> = ["critical", "warning", "info"];
  if (!audit.issues.length) {
    return <div className="seo-ok"><CheckCircle2 size={14}/> {t("seo.auditOk")}</div>;
  }
  return <div className="seo-issues">
    {groups.map(level => {
      const items = audit.issues.filter(item => item.level === level);
      if (!items.length) return null;
      return <div className={"seo-issue-group " + levelClass(level)} key={level}>
        <div className="seo-issue-head">{levelIcon(level)}<strong>{t(LEVEL_KEYS[level])}</strong><span>{items.length}</span></div>
        {items.map(item => <div className="seo-issue" key={item.id}>
          <div className="seo-issue-title">{item.title}</div>
          <div className="seo-issue-detail">{item.detail}</div>
          {item.url ? <a href={item.url} target="_blank" rel="noreferrer">{item.url.replace(/^https?:\/\//, "")}<ArrowUpRight size={11}/></a> : null}
        </div>)}
      </div>;
    })}
  </div>;
}

export function SeoCard({
  projectId,
  seo,
  onReload,
  disabled,
  hasRelease,
}: {
  projectId: string;
  seo: HostingSeoView;
  onReload: () => Promise<void>;
  disabled?: boolean;
  /** Аудит требует активный релиз; режим можно выбрать и до первой публикации. */
  hasRelease: boolean;
}) {
  const { t, tp, formatDate, formatNumber } = useI18n();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [audit, setAudit] = useState<HostingSeoAudit | null>(seo.audit);
  const [googleToken, setGoogleToken] = useState("");
  // Родитель перечитывает состояние после смены режима; не держим старый аудит от
  // предыдущего проекта/релиза, если компонент остался смонтированным.
  useEffect(() => { setAudit(seo.audit); }, [seo.audit]);

  const setMode = async (mode: HostingRoutingMode) => {
    if (mode === seo.routingMode || busy) return;
    setBusy("mode");
    setError("");
    try {
      await updateHostingSeo(projectId, mode);
      await onReload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy("");
    }
  };

  const setSlash = async (slash: HostingTrailingSlash) => {
    if (slash === seo.trailingSlash || busy) return;
    setBusy("slash");
    setError("");
    try {
      await updateHostingSeo(projectId, { trailingSlash: slash });
      await onReload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy("");
    }
  };

  const saveGoogle = async (remove = false) => {
    if (busy || (!remove && !googleToken.trim())) return;
    setBusy("google");
    setError("");
    try {
      await updateHostingSeo(projectId, { googleVerification: remove ? null : googleToken.trim() });
      if (remove) setGoogleToken("");
      await onReload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy("");
    }
  };

  const auditNow = async () => {
    setBusy("audit");
    setError("");
    try {
      const result = await runHostingSeoAudit(projectId);
      setAudit(result.audit);
      await onReload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy("");
    }
  };

  const effective = seo.effectiveRoutingMode;
  return <div className="hosting-seo-card">
    <div className="hosting-section-head">
      <div className="hosting-section-title"><Search size={14}/><strong>{t("seo.title")}</strong></div>
      <button className="ghost-button" onClick={() => void auditNow()} disabled={Boolean(busy) || disabled || !hasRelease}>
        {busy === "audit" ? <Loader2 size={13} className="spin"/> : <RefreshCw size={13}/>} {t("seo.check")}
      </button>
    </div>

    {error ? <div className="hosting-alert error"><AlertTriangle size={13}/><span>{error}</span></div> : null}

    <div className="seo-grid">
      <div className="seo-block">
        <span className="seo-label">{t("seo.primary")}</span>
        <a className="hosting-url" href={seo.primaryUrl} target="_blank" rel="noreferrer">
          {seo.primaryUrl.replace(/^https?:\/\//, "")}<ArrowUpRight size={12}/>
        </a>
        {seo.canonicalHostname
          ? <small>{t("seo.primaryCustomBefore")} <span>{seo.platformUrl.replace(/^https?:\/\//, "")}</span> {t("seo.primaryCustomAfter")}</small>
          : <small>{t("seo.primaryPlatform")}</small>}
      </div>

      <div className="seo-block">
        <span className="seo-label">{t("seo.indexability")}</span>
        <div className="seo-files">
          <a href={seo.sitemapUrl} target="_blank" rel="noreferrer"><FileCheck2 size={13}/> sitemap.xml <span>{t(SOURCE_KEYS[seo.sitemapSource])}{seo.sitemapChunks ? tp("seo.chunks", seo.sitemapChunks) : ""}</span></a>
          <a href={seo.robotsUrl} target="_blank" rel="noreferrer"><ShieldCheck size={13}/> robots.txt <span>{t(SOURCE_KEYS[seo.robotsSource])}</span></a>
          <span className={seo.has404 ? "seo-good" : "seo-muted"}>{seo.has404 ? <CheckCircle2 size={13}/> : <Info size={13}/>} 404.html {seo.has404 ? t("seo.present") : t("seo.absent")}</span>
          <span className={seo.cdn?.enabled ? "seo-good" : "seo-muted"}>{seo.cdn?.enabled ? <CheckCircle2 size={13}/> : <Info size={13}/>} CDN purge {seo.cdn?.enabled ? t("seo.cdnOn") : t("seo.cdnOff")}</span>
        </div>
        <small>{t("seo.cdnHint")}</small>
      </div>
    </div>

    <div className="seo-mode">
      <div className="seo-mode-head">
        <span className="seo-label">{t("seo.modeTitle")}</span>
        <span className="seo-effective">{t("seo.effective")} <strong>{t(MODE_LABELS[effective])}</strong>{seo.routingMode === "auto" ? t("seo.autoDetected") : ""}</span>
      </div>
      <div className="seo-mode-options" role="radiogroup" aria-label={t("seo.modeGroup")}>
        {MODES.map(mode => <button
          key={mode}
          type="button"
          role="radio"
          aria-checked={seo.routingMode === mode}
          className={"seo-mode-option " + (seo.routingMode === mode ? "active" : "")}
          onClick={() => void setMode(mode)}
          disabled={Boolean(busy) || disabled}
          title={t(MODE_HINTS[mode])}
        >
          <strong>{t(MODE_LABELS[mode])}</strong>
          <span>{t(MODE_HINTS[mode])}</span>
          {seo.routingMode === mode && busy === "mode" ? <Loader2 size={12} className="spin"/> : null}
        </button>)}
      </div>
    </div>

    <div className="seo-mode">
      <div className="seo-mode-head">
        <span className="seo-label">{t("seo.slashTitle")}</span>
        <span className="seo-effective">{t("seo.effective")} <strong>{t(SLASH_LABELS[seo.trailingSlash])}</strong></span>
      </div>
      <div className="seo-mode-options" role="radiogroup" aria-label={t("seo.slashGroup")}>
        {SLASHES.map(item => <button
          key={item}
          type="button"
          role="radio"
          aria-checked={seo.trailingSlash === item}
          className={"seo-mode-option " + (seo.trailingSlash === item ? "active" : "")}
          onClick={() => void setSlash(item)}
          disabled={Boolean(busy) || disabled}
          title={t(SLASH_HINTS[item])}
        >
          <strong>{t(SLASH_LABELS[item])}</strong>
          <span>{t(SLASH_HINTS[item])}</span>
          {seo.trailingSlash === item && busy === "slash" ? <Loader2 size={12} className="spin"/> : null}
        </button>)}
      </div>
    </div>

    <div className="seo-block seo-redirects">
      <span className="seo-label">{t("seo.redirects")}</span>
      {seo.redirects.present ? <>
        <small>{t("seo.redirectsCount", { file: "_redirects", count: formatNumber(seo.redirects.count) })}</small>
        {seo.redirects.errors.length ? <div className="seo-warning">
          <AlertTriangle size={13}/>
          <span>{seo.redirects.errors.slice(0, 4).join(" · ")}</span>
        </div> : null}
      </> : <small>{t("seo.redirectsMissing", { file: "_redirects" })}</small>}
      <small className="seo-muted">{t("seo.redirectsRules", { star: "*", splat: ":splat" })}</small>
    </div>

    <div className="seo-block seo-search-console">
      <div className="hosting-section-title"><Search size={13}/><strong>{t("seo.gsc")}</strong></div>
      {seo.googleVerification ? <>
        <small>{seo.googleVerificationReady ? t("seo.gscReady") : t("seo.gscPending")}<a href={seo.googleVerificationUrl ?? seo.primaryUrl} target="_blank" rel="noreferrer">{seo.googleVerificationUrl ?? t("seo.gscOpen")}<ArrowUpRight size={11}/></a>. {t("seo.gscAdd")}</small>
        <button className="ghost-button" type="button" onClick={() => void saveGoogle(true)} disabled={Boolean(busy)}>{t("seo.gscRemove")}</button>
      </> : <>
        <small>{t("seo.gscHint", { file: "google<token>.html" })}</small>
        <div className="seo-token-row">
          <input
            value={googleToken}
            onChange={event => setGoogleToken(event.target.value)}
            placeholder="google-site-verification token"
            aria-label={t("seo.gscTokenLabel")}
            disabled={Boolean(busy) || disabled}
          />
          <button className="ghost-button" type="button" onClick={() => void saveGoogle()} disabled={Boolean(busy) || disabled || !googleToken.trim()}>
            {busy === "google" ? <Loader2 size={12} className="spin"/> : null} {t("seo.save")}
          </button>
        </div>
      </>}
    </div>

    <div className="seo-audit">
      <div className="seo-audit-head">
        <span className="seo-label">{t("seo.audit")}</span>
        {audit?.checkedAt ? <span className="seo-muted">{t("seo.auditMeta", { date: formatDate(audit.checkedAt, AUDIT_DATE_OPTIONS), pages: formatNumber(audit.pages) })}</span> : null}
      </div>
      {audit ? <>
        {seo.auditStale ? <div className="seo-stale"><Info size={13}/> {t("seo.auditStale")}</div> : null}
        <AuditList audit={audit}/>
      </> : <div className="seo-empty">
        <Globe2 size={16}/>
        <span>{t("seo.auditEmpty")}</span>
      </div>}
    </div>
  </div>;
}
