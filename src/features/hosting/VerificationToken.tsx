import { useState } from "react";
import { ArrowUpRight, Info, Loader2, Search } from "lucide-react";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import { updateHostingSeo } from "../../lib/hosting-api";

/**
 * Подтверждение владения сайтом для поисковика.
 *
 * Оба поисковика принимают HTML-файл в корне сайта, поэтому блок один и тот же: меняются только
 * подписи и имя файла. Файл лежит в overlay, а не в релизе, — включить и выключить проверку можно
 * без новой публикации.
 */
export type VerificationProvider = "google" | "yandex";

type ProviderLabels = {
  title: MessageKey;
  ready: MessageKey;
  pending: MessageKey;
  add: MessageKey;
  open: MessageKey;
  remove: MessageKey;
  hint: MessageKey;
  /** Второе пояснение под подсказкой: какой тип ресурса нужен в кабинете поисковика. */
  note?: MessageKey;
  tokenLabel: MessageKey;
  file: string;
  placeholder: string;
};

const PROVIDERS: Record<VerificationProvider, ProviderLabels> = {
  google: {
    title: "seo.gsc",
    ready: "seo.gscReady",
    pending: "seo.gscPending",
    add: "seo.gscAdd",
    open: "seo.gscOpen",
    remove: "seo.gscRemove",
    hint: "seo.gscHint",
    note: "seo.gscDomain",
    tokenLabel: "seo.gscTokenLabel",
    file: "google<код>.html",
    placeholder: "9c820dd2256e29ba",
  },
  yandex: {
    title: "seo.yw",
    ready: "seo.ywReady",
    pending: "seo.ywPending",
    add: "seo.ywAdd",
    open: "seo.ywOpen",
    remove: "seo.ywRemove",
    hint: "seo.ywHint",
    tokenLabel: "seo.ywTokenLabel",
    file: "yandex_<код>.html",
    placeholder: "32faf5573ab4df9a",
  },
};

export function VerificationToken({
  projectId,
  kind,
  saved,
  ready,
  url,
  onReload,
  disabled,
}: {
  projectId: string;
  kind: VerificationProvider;
  /** Токен сохранён в настройках сайта. */
  saved: boolean;
  /** Файл уже лежит в overlay и отдаётся сайтом. */
  ready: boolean;
  url: string | null;
  onReload: () => Promise<void>;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const labels = PROVIDERS[kind];
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const save = async (remove = false) => {
    if (busy || (!remove && !token.trim())) return;
    setBusy(true);
    setError("");
    try {
      const value = remove ? null : token.trim();
      await updateHostingSeo(projectId, kind === "google" ? { googleVerification: value } : { yandexVerification: value });
      if (remove) setToken("");
      await onReload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  return <div className="seo-block seo-search-console">
    <div className="hosting-section-title"><Search size={13}/><strong>{t(labels.title)}</strong></div>
    {saved
      ? <>
          <small>{ready ? t(labels.ready) : t(labels.pending)}<a href={url ?? "#"} target="_blank" rel="noreferrer">{url ?? t(labels.open)}<ArrowUpRight size={11}/></a>. {t(labels.add)}</small>
          <button className="ghost-button" type="button" onClick={() => void save(true)} disabled={busy}>{t(labels.remove)}</button>
        </>
      : <>
          <small>{t(labels.hint, { file: labels.file })}</small>
          {labels.note ? <small>{t(labels.note)}</small> : null}
          <div className="seo-token-row">
            <input
              value={token}
              onChange={event => setToken(event.target.value)}
              placeholder={labels.placeholder}
              aria-label={t(labels.tokenLabel)}
              disabled={busy || disabled}
            />
            <button className="ghost-button" type="button" onClick={() => void save()} disabled={busy || disabled || !token.trim()}>
              {busy ? <Loader2 size={12} className="spin"/> : null} {t("seo.save")}
            </button>
          </div>
        </>}
    {error ? <div className="hosting-alert error"><Info size={12}/><span>{error}</span></div> : null}
  </div>;
}
