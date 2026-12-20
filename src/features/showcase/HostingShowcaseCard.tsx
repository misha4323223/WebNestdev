import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, Clock3, EyeOff, Image as ImageIcon, Loader2, Pencil, Sparkles, TriangleAlert } from "lucide-react";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import {
  getProjectShowcase,
  removeProjectShowcase,
  saveProjectShowcase,
  type HostingShowcaseState,
  type ShowcaseCategory,
} from "../../lib/showcase-api";
import "./hosting-showcase.css";

const CATEGORY_OPTIONS: Array<{ value: ShowcaseCategory; key: MessageKey }> = [
  { value: "site", key: "showcase.category.site" },
  { value: "shop", key: "showcase.category.shop" },
  { value: "app", key: "showcase.category.app" },
  { value: "game", key: "showcase.category.game" },
];

const CATEGORY_KEYS: Record<ShowcaseCategory, MessageKey> = {
  site: "showcase.category.site",
  shop: "showcase.category.shop",
  app: "showcase.category.app",
  game: "showcase.category.game",
};

/**
 * Карточка «Показ на витрине» во вкладке «Публикация». Показывается владельцу только
 * после публикации сайта. Включение и правка идут через отдельный API витрины; сама
 * публикация и её файлы не меняются.
 */
export function HostingShowcaseCard({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [state, setState] = useState<HostingShowcaseState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"" | "save" | "remove">("");
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [category, setCategory] = useState<ShowcaseCategory>("site");
  const [authorName, setAuthorName] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const coverTimer = useRef<number | null>(null);

  const applyForm = useCallback((next: HostingShowcaseState) => {
    const source = next.entry ?? next.defaults;
    setTitle(source.title);
    setSummary(source.summary);
    setCategory(source.category);
    setAuthorName(source.authorName);
  }, []);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const next = await getProjectShowcase(projectId);
      setState(next);
      if (!quiet) applyForm(next);
      setError("");
    } catch (caught) {
      if (!quiet) setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [projectId, applyForm]);

  useEffect(() => {
    void load();
    return () => {
      if (coverTimer.current) window.clearTimeout(coverTimer.current);
    };
  }, [load]);

  // Новый проект в той же панели: сбрасываем прошлое состояние и форму.
  // biome-ignore lint/correctness/useExhaustiveDependencies: projectId is a trigger, not a value used here
  useEffect(() => {
    setState(null);
    setEditing(false);
    setSaved(false);
    setError("");
  }, [projectId]);

  const entry = state?.entry ?? null;
  const visible = entry?.status === "approved";
  const pending = entry?.status === "pending";
  const hidden = entry?.status === "hidden";

  function toggle() {
    if (!state || loading || busy || hidden) return;
    setError("");
    setSaved(false);
    if (entry) {
      void remove();
      return;
    }
    if (editing) {
      setEditing(false);
      return;
    }
    applyForm(state);
    setEditing(true);
  }

  async function save() {
    if (busy) return;
    const cleanTitle = title.trim();
    if (cleanTitle.length < 2) {
      setError(t("showcase.hosting.titleRequired"));
      return;
    }
    setBusy("save");
    setError("");
    setSaved(false);
    try {
      const next = await saveProjectShowcase(projectId, {
        title: cleanTitle,
        summary: summary.trim(),
        category,
        authorName: authorName.trim(),
      });
      setState(next);
      applyForm(next);
      setEditing(false);
      setSaved(true);
      // Обложка снимается в фоне: один тихий перезапрос покажет её, когда она готова.
      if (coverTimer.current) window.clearTimeout(coverTimer.current);
      coverTimer.current = window.setTimeout(() => {
        void getProjectShowcase(projectId).then(fresh => setState(fresh)).catch(() => undefined);
      }, 6000);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setSaved(false);
    } finally {
      setBusy("");
    }
  }

  async function remove() {
    if (busy) return;
    setBusy("remove");
    setError("");
    setSaved(false);
    try {
      const next = await removeProjectShowcase(projectId);
      setState(next);
      setEditing(false);
      applyForm(next);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy("");
    }
  }

  return <section className={"showcase-optin" + (visible || pending ? " is-on" : "")}>
    <div className="showcase-optin-head">
      <span className="showcase-optin-icon" aria-hidden="true"><Sparkles size={15}/></span>
      <div className="showcase-optin-copy">
        <strong>{t("showcase.hosting.title")}</strong>
        <span>{t("showcase.hosting.text")}</span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={visible || pending}
        aria-label={t("showcase.hosting.title")}
        className="showcase-optin-switch"
        onClick={toggle}
        disabled={loading || Boolean(busy) || hidden || !state?.live}
      >
        <span className="showcase-optin-knob"/>
      </button>
    </div>

    {error ? <div className="showcase-optin-message error"><TriangleAlert size={13}/><span>{error}</span></div> : null}
    {hidden ? <div className="showcase-optin-message note"><EyeOff size={13}/><span>{entry?.moderationNote ? t("showcase.hosting.hiddenReason", { reason: entry.moderationNote }) : t("showcase.hosting.hiddenByAdmin")}</span></div> : null}
    {pending ? <div className="showcase-optin-message note"><Clock3 size={13}/><span>{t("showcase.hosting.pending")}</span></div> : null}
    {loading && !state ? <div className="showcase-optin-loading"><Loader2 size={13} className="spin"/> {t("showcase.hosting.loading")}</div> : null}

    {state && !editing && entry && !hidden ? <div className="showcase-optin-preview">
      <span className="showcase-optin-thumb">
        {entry.coverUrl ? <img src={entry.coverUrl} alt=""/> : <ImageIcon size={16}/>}
      </span>
      <div className="showcase-optin-summary">
        <strong>{entry.title}</strong>
        <span>{t(CATEGORY_KEYS[entry.category])}</span>
        <small className={"showcase-optin-status" + (pending ? " is-pending" : "")}>
          <i aria-hidden="true"/> {pending ? t("showcase.hosting.pendingShort") : saved ? t("showcase.hosting.saved") : t("showcase.hosting.enabled")}
        </small>
      </div>
      <div className="showcase-optin-preview-actions">
        <button type="button" className="ghost-button" onClick={() => { setError(""); setSaved(false); applyForm(state); setEditing(true); }} disabled={Boolean(busy)}>
          <Pencil size={12}/> {t("showcase.hosting.edit")}
        </button>
        {!pending ? <a className="showcase-optin-link" href="/showcase#community" target="_blank" rel="noreferrer">
          {t("showcase.hosting.openShowcase")} <ArrowUpRight size={12}/>
        </a> : null}
      </div>
    </div> : null}

    {state && editing ? <form className="showcase-optin-form" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label className="showcase-optin-field">
        <span>{t("showcase.hosting.nameLabel")}</span>
        <input
          autoFocus
          value={title}
          onChange={event => setTitle(event.target.value)}
          placeholder={t("showcase.hosting.namePlaceholder")}
          maxLength={80}
          disabled={busy === "save"}
        />
      </label>
      <label className="showcase-optin-field">
        <span>{t("showcase.hosting.summaryLabel")}</span>
        <textarea
          value={summary}
          onChange={event => setSummary(event.target.value)}
          placeholder={t("showcase.hosting.summaryPlaceholder")}
          maxLength={240}
          rows={3}
          disabled={busy === "save"}
        />
      </label>
      <div className="showcase-optin-grid">
        <label className="showcase-optin-field">
          <span>{t("showcase.hosting.categoryLabel")}</span>
          <select value={category} onChange={event => setCategory(event.target.value as ShowcaseCategory)} disabled={busy === "save"}>
            {CATEGORY_OPTIONS.map(option => <option key={option.value} value={option.value}>{t(option.key)}</option>)}
          </select>
        </label>
        <label className="showcase-optin-field">
          <span>{t("showcase.hosting.authorLabel")}</span>
          <input
            value={authorName}
            onChange={event => setAuthorName(event.target.value)}
            placeholder={t("showcase.hosting.authorPlaceholder")}
            maxLength={40}
            disabled={busy === "save"}
          />
        </label>
      </div>
      <p className="showcase-optin-hint">{t("showcase.hosting.coverHint")}</p>
      <div className="showcase-optin-actions">
        <button type="submit" className="primary-button" disabled={Boolean(busy)}>
          {busy === "save" ? <Loader2 size={13} className="spin"/> : <Check size={13}/>}
          {busy === "save" ? t("showcase.hosting.saving") : entry ? t("showcase.hosting.save") : t("showcase.hosting.toggleOn")}
        </button>
        <button type="button" className="ghost-button" onClick={() => { setEditing(false); setError(""); if (state) applyForm(state); }} disabled={Boolean(busy)}>
          {t("showcase.hosting.cancel")}
        </button>
      </div>
    </form> : null}
  </section>;
}
