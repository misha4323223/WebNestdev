import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle, Check, Clock3, Copy, ExternalLink, FileCode2, Globe2, Loader2,
  Pencil, RefreshCw, Rocket, ShieldCheck, Trash2, EyeOff, X,
} from "lucide-react";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import {
  createHosting, deleteHosting, getHosting, getHostingReleaseLog, publishHosting,
  rollbackHosting, unpublishHosting, updateHostingSlug, type HostingRelease, type HostingState,
} from "../../lib/hosting-api";
import { reachGoal } from "../../lib/analytics";
import { CustomDomainCard } from "./CustomDomainCard";
import { SeoCard } from "./SeoCard";
import { HostingShowcaseCard } from "../showcase/HostingShowcaseCard";

type SiteStatus = "draft" | "live" | "unpublished" | "suspended" | "deleted";

const STATUS_KEYS: Record<SiteStatus, MessageKey> = {
  draft: "hosting.status.draft",
  live: "hosting.status.live",
  unpublished: "hosting.status.unpublished",
  suspended: "hosting.status.suspended",
  deleted: "hosting.status.deleted",
};

const RELEASE_STATUS_KEYS: Record<HostingRelease["status"], MessageKey> = {
  ready: "hosting.releaseStatus.ready",
  building: "hosting.releaseStatus.building",
  failed: "hosting.releaseStatus.failed",
  deleted: "hosting.releaseStatus.deleted",
};

const DATE_OPTIONS: Intl.DateTimeFormatOptions = { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" };

/**
 * Вкладка «Публикация». Сайт — не процесс: после публикации файлы лежат на диске и отдаются
 * Caddy, поэтому здесь нет кнопки «запустить сервер». Пока идёт сборка, панель опрашивает
 * статус; после неё показывает URL и историю релизов.
 */
export function HostingPanel({ projectId }: { projectId: string }) {
  const { t, tp, formatDate, formatNumber } = useI18n();
  const [state, setState] = useState<HostingState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [log, setLog] = useState<{ releaseId: string; text: string } | null>(null);
  const [newSlug, setNewSlug] = useState("");
  const [editingSlug, setEditingSlug] = useState(false);
  const [slugValue, setSlugValue] = useState("");

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const next = await getHosting(projectId);
      setState(next);
      setError("");
    } catch (caught) {
      if (!quiet) setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: projectId is a trigger: switching projects resets the slug editor
  useEffect(() => { setEditingSlug(false); setSlugValue(""); setNewSlug(""); }, [projectId]);

  // Сборка идёт на сервере; страница не должна держать WebSocket ради одного статуса.
  // Опрос прекращается, как только `building` исчезает из состояния.
  useEffect(() => {
    if (!state) return;
    const building = Boolean(state.site?.publishingReleaseId) || state.releases.some(release => release.status === "building");
    if (!building) return;
    const timer = window.setTimeout(() => { void load(true); }, 2500);
    return () => window.clearTimeout(timer);
  }, [state, load]);

  const run = async (name: string, action: () => Promise<unknown>) => {
    setBusy(name);
    setError("");
    try {
      await action();
      await load(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy("");
    }
  };

  const createAndPublish = () => run("create", async () => {
    await createHosting(projectId, newSlug.trim() || undefined);
    try {
      await publishHosting(projectId);
      reachGoal("site_published");
    } catch (error) {
      // Сайт уже создан; показываем карточку и ошибку публикации, а не пустой hero.
      await load(true);
      throw error;
    }
  });

  const startEditSlug = () => {
    if (!state?.site) return;
    setSlugValue(state.site.slug);
    setEditingSlug(true);
    setError("");
  };

  const saveSlug = () => {
    const candidate = slugValue.trim();
    if (!candidate) {
      setError(t("hosting.errorSlug"));
      return;
    }
    void run("slug", async () => {
      await updateHostingSlug(projectId, candidate);
      setEditingSlug(false);
    });
  };

  const publish = () => run("publish", async () => {
    await publishHosting(projectId);
    reachGoal("site_published");
  });
  const rollback = (release: HostingRelease) => {
    if (!window.confirm(t("hosting.confirmRollback", { id: release.id.slice(0, 8) }))) return;
    void run("rollback", () => rollbackHosting(projectId, release.id));
  };
  const unpublish = () => {
    if (!window.confirm(t("hosting.confirmUnpublish"))) return;
    void run("unpublish", () => unpublishHosting(projectId));
  };
  const remove = () => {
    if (!window.confirm(t("hosting.confirmDelete"))) return;
    void run("delete", () => deleteHosting(projectId));
  };

  const openLog = async (release: HostingRelease) => {
    try {
      const result = await getHostingReleaseLog(projectId, release.id);
      setLog({ releaseId: release.id, text: [result.error, result.buildLog].filter(Boolean).join("\n\n") || t("hosting.logEmpty") });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError(t("hosting.copyFailed"));
    }
  };

  const functionsText = (count: number) => tp("hosting.functions", count);
  const jobsText = (count: number) => tp("hosting.jobs", count);
  const bytesText = (bytes: number) => {
    if (!bytes) return t("hosting.bytes.b", { value: 0 });
    if (bytes < 1024 * 1024) return t("hosting.bytes.kb", { value: formatNumber(Math.round(bytes / 1024)) });
    return t("hosting.bytes.mb", { value: formatNumber(bytes / 1024 / 1024, { maximumFractionDigits: 1 }) });
  };
  const statusText = (status: SiteStatus) => t(STATUS_KEYS[status]);
  const releaseStatusText = (status: HostingRelease["status"]) => t(RELEASE_STATUS_KEYS[status]);

  const site = state?.site && state.site.status !== "deleted" ? state.site : null;
  const building = Boolean(site?.publishingReleaseId) || Boolean(state?.releases.some(release => release.status === "building"));
  const latestFailed = state?.releases.find(release => release.status === "failed");
  const failedLog = latestFailed && log?.releaseId === latestFailed.id ? log.text : "";
  const project = state?.project;
  const functions = project?.functions ?? 0;
  const jobs = project?.jobs ?? 0;
  const withFunctions = project?.kind === "static-functions";
  const canPublish = Boolean(state?.enabled) && (project?.canPublish ?? true);
  const publishReason = project && !project.canPublish ? project.reason : "";

  return <section className="hosting-panel panel">
    <div className="panel-title hosting-head">
      <div className="panel-title-strong">
        <Globe2 size={15}/>
        <strong>{t("hosting.title")}</strong>
      </div>
      <div className="hosting-head-actions">
        <button className="ghost-button" onClick={() => void load()} disabled={loading || Boolean(busy)} title={t("hosting.refreshTitle")}>
          <RefreshCw size={13} className={loading ? "spin" : ""}/> {t("hosting.refresh")}
        </button>
      </div>
    </div>

    <div className="hosting-scroll">
      {loading && !state ? <div className="hosting-empty"><Loader2 size={18} className="spin"/><span>{t("hosting.loading")}</span></div> : null}

      {error ? <div className="hosting-alert error"><AlertTriangle size={14}/><span>{error}</span></div> : null}

      {state && !state.enabled ? <div className="hosting-alert warn">
        <ShieldCheck size={14}/>
        <span>{t("hosting.disabled")}</span>
      </div> : null}

      {publishReason ? <div className="hosting-alert warn">
        <AlertTriangle size={14}/>
        <span>{publishReason}</span>
      </div> : null}

      {!loading && state && !site ? <div className="hosting-hero">
        <div className="hosting-hero-icon"><Globe2 size={28}/></div>
        <div>
          <span className="hosting-kicker">{project?.label ?? t("hosting.kicker")}</span>
          <h2>{t("hosting.heroTitle")} <em>{state.domain}</em></h2>
          <p>{withFunctions
            ? t("hosting.heroTextFunctions", { functions: functionsText(functions) })
            : t("hosting.heroTextStatic")}</p>
        </div>
        <label className="hosting-name-field">
          <span>{t("hosting.nameLabel")}</span>
          <div className="hosting-name-box">
            <input
              value={newSlug}
              onChange={event => setNewSlug(event.target.value)}
              placeholder={t("hosting.namePlaceholder")}
              maxLength={63}
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
            />
            <span>.{state.domain}</span>
          </div>
          <small>{t("hosting.nameHint")}</small>
        </label>
        <div className="hosting-hero-facts">
          {withFunctions ? <span><FileCode2 size={13}/> {functionsText(functions)}</span> : null}
          {jobs > 0 ? <span><Clock3 size={13}/> {jobsText(jobs)}</span> : null}
          <span><Rocket size={13}/> {t("hosting.limitSize", { size: formatNumber(Math.round(state.limits.maxReleaseBytes / 1024 / 1024)) })}</span>
          <span><FileCode2 size={13}/> {tp("hosting.filesLimit", state.limits.maxFiles)}</span>
          <span><Clock3 size={13}/> {tp("hosting.keepReleases", state.limits.keepReleases)}</span>
        </div>
        <button
          className="primary-button hosting-primary"
          onClick={() => void createAndPublish()}
          disabled={!canPublish || Boolean(busy) || !newSlug.trim()}
          title={publishReason || undefined}
        >
          {busy === "create" || busy === "publish" ? <Loader2 size={14} className="spin"/> : <Rocket size={14}/>} {t("hosting.publishHero")}
        </button>
      </div> : null}

      {site ? <>
        <div className="hosting-site-card">
          <div className="hosting-site-top">
            <div>
              <span className="hosting-kicker">{t("hosting.address")}</span>
              {editingSlug ? <div className="hosting-slug-editor">
                <div className="hosting-slug-input">
                  <input
                    autoFocus
                    value={slugValue}
                    onChange={event => setSlugValue(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === "Enter") { event.preventDefault(); saveSlug(); }
                      if (event.key === "Escape") { setEditingSlug(false); setError(""); }
                    }}
                    maxLength={63}
                    spellCheck={false}
                    autoCapitalize="none"
                    autoCorrect="off"
                    aria-label={t("hosting.nameLabel")}
                    disabled={busy === "slug"}
                  />
                  <span>.{state?.domain}</span>
                </div>
                <button className="ghost-button" onClick={saveSlug} disabled={Boolean(busy)}>
                  {busy === "slug" ? <Loader2 size={12} className="spin"/> : <Check size={12}/>} {t("hosting.save")}
                </button>
                <button className="icon-button" title={t("hosting.cancel")} aria-label={t("hosting.cancel")} onClick={() => { setEditingSlug(false); setError(""); }} disabled={busy === "slug"}><X size={13}/></button>
                <small>{t("hosting.slugChanged")}</small>
              </div> : <div className="hosting-url-row">
                {site.url
                  ? <a href={site.url} target="_blank" rel="noreferrer" className="hosting-url">{site.url.replace(/^https?:\/\//, "")}<ExternalLink size={12}/></a>
                  : <span className="hosting-url muted">{site.slug}.{state?.domain}</span>}
                {site.url ? <button className="icon-button" title={t("hosting.copyAddress")} aria-label={t("hosting.copyAddress")} onClick={() => void copyUrl(site.url!)}>{copied ? <Check size={13}/> : <Copy size={13}/>}</button> : null}
                <button className="ghost-button hosting-edit-address" title={t("hosting.changeAddress")} onClick={startEditSlug} disabled={Boolean(busy) || building}><Pencil size={12}/> {t("hosting.changeAddress")}</button>
              </div>}
            </div>
            <span className={"hosting-badge " + site.status}>{statusText(site.status)}</span>
          </div>
          <div className="hosting-meta">
            <span>{t("hosting.metaRelease")} <strong>{site.activeReleaseId ? shortId(site.activeReleaseId) : t("hosting.none")}</strong></span>
            <span>{t("hosting.metaComposition")} <strong>{withFunctions ? t("hosting.compositionFunctions", { functions: functionsText(functions) }) : t("hosting.compositionStatic")}</strong></span>
            <span>{t("hosting.metaUpdated")} <strong>{formatDate(site.updatedAt, DATE_OPTIONS)}</strong></span>
            <span>{t("hosting.metaStorage")} <strong>{bytesText(state?.releases.filter(release => release.status === "ready").reduce((sum, release) => sum + release.bytes, 0) ?? 0)}</strong></span>
          </div>
          {site.suspendReason ? <div className="hosting-note danger"><AlertTriangle size={13}/> {t("hosting.suspended", { reason: site.suspendReason })}</div> : null}
          {site.lastError ? <div className="hosting-note error"><AlertTriangle size={13}/> {t("hosting.lastError", { error: site.lastError })}</div> : null}
          {building ? <div className="hosting-building"><Loader2 size={14} className="spin"/> {t("hosting.building")}</div> : null}
          <div className="hosting-actions">
            {site.status === "suspended" ? <span className="hosting-muted">{t("hosting.suspendLocked")}</span> : <>
              <button
                className="primary-button"
                onClick={() => void publish()}
                disabled={!canPublish || building || Boolean(busy)}
                title={publishReason || undefined}
              >
                {building ? <Loader2 size={14} className="spin"/> : <Rocket size={14}/>} {site.activeReleaseId ? t("hosting.republish") : t("hosting.publish")}
              </button>
              {site.status === "live" ? <button className="ghost-button" onClick={unpublish} disabled={building || Boolean(busy)}><EyeOff size={13}/> {t("hosting.unpublish")}</button> : null}
            </>}
            <button className="ghost-button danger" onClick={remove} disabled={Boolean(busy)}><Trash2 size={13}/> {t("hosting.delete")}</button>
          </div>
        </div>

        {site.status === "live" && site.activeReleaseId ? <HostingShowcaseCard projectId={projectId}/> : null}

        {state?.customDomains?.enabled ? <CustomDomainCard
          projectId={projectId}
          enabled={state.customDomains.enabled}
          limit={state.customDomains.limit}
        /> : null}

        {state?.seo ? <SeoCard
          projectId={projectId}
          seo={state.seo}
          onReload={() => load(true)}
          disabled={building || Boolean(busy)}
          hasRelease={Boolean(site.activeReleaseId)}
        /> : null}

        {state?.releases.length ? <div className="hosting-releases">
          <div className="hosting-section-head"><strong>{t("hosting.history")}</strong><span>{t("hosting.historyCount", { shown: state.releases.length, total: state.limits.keepReleases })}</span></div>
          <div className="hosting-release-list">
            {state.releases.map(release => <div className={"hosting-release " + (release.id === site.activeReleaseId ? "active" : "")} key={release.id}>
              <div className="hosting-release-main">
                <span className={"hosting-dot " + release.status}/>
                <div>
                  <strong>{release.id === site.activeReleaseId ? t("hosting.releaseActive") : release.status === "failed" ? t("hosting.releaseFailed") : t("hosting.releaseNamed", { id: shortId(release.id) })}</strong>
                  <span>{formatDate(release.createdAt, DATE_OPTIONS)} · {tp("hosting.releaseFiles", release.files)} · {bytesText(release.bytes)}</span>
                </div>
              </div>
              <div className="hosting-release-actions">
                <span className={"hosting-status " + release.status}>{releaseStatusText(release.status)}</span>
                {site.status === "live" && release.status === "ready" && release.id !== site.activeReleaseId ? <button className="ghost-button" onClick={() => rollback(release)} disabled={building || Boolean(busy)}>{t("hosting.revert")}</button> : null}
                {release.status === "failed" ? <button className="ghost-button" onClick={() => void openLog(release)}>{t("hosting.log")}</button> : null}
              </div>
            </div>)}
          </div>
          {failedLog ? <pre className="hosting-log">{failedLog}</pre> : null}
        </div> : null}
      </> : null}

      {state ? <p className="hosting-footnote">{withFunctions ? t("hosting.footnoteFunctions") : t("hosting.footnoteStatic")}</p> : null}
    </div>
  </section>;
}

function shortId(id: string) {
  return id.slice(0, 8);
}
