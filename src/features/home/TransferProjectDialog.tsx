import { useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowRightLeft, RefreshCw, X } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";
import { transferProject, type Project } from "../../lib/project-api";

/**
 * Перенос проекта другому аккаунту по почте получателя. Окно просит адрес и
 * подтверждение: после переноса проект исчезает из списка прежнего владельца.
 */
export function TransferProjectDialog({ project, onClose, onTransferred }: {
  project: Project;
  onClose: () => void;
  onTransferred: (project: Project, email: string) => void;
}) {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const close = () => { if (!busy) onClose(); };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const address = email.trim();
    if (!address || busy) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError(t("home.projects.transferInvalidEmail"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await transferProject(project.id, address);
      onTransferred(project, result.to.email);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("home.projects.transferFailed"));
    } finally {
      setBusy(false);
    }
  }

  return createPortal(<div className="modal-backdrop" role="presentation" onMouseDown={close}>
    <form className="modal transfer-modal" role="dialog" aria-modal="true" aria-labelledby="transfer-title" onSubmit={submit} onMouseDown={event => event.stopPropagation()}>
      <header className="modal-head">
        <div>
          <h2 id="transfer-title">{t("home.projects.transferTitle")}</h2>
        </div>
        <button type="button" className="icon-button" onClick={close} disabled={busy} aria-label={t("home.projects.transferCancel")} title={t("home.projects.transferCancel")}><X size={16}/></button>
      </header>
      <div className="modal-body">
        <p className="modal-lead">{t("home.projects.transferDesc", { name: project.name })}</p>
        <label className="transfer-field">
          <span>{t("home.projects.transferEmail")}</span>
          <input
            type="email"
            value={email}
            onChange={event => { setEmail(event.target.value); setError(""); }}
            placeholder={t("home.projects.transferPlaceholder")}
            autoComplete="email"
            maxLength={200}
            required
            disabled={busy}
          />
        </label>
        {error && <div className="settings-error" role="alert">{error}</div>}
      </div>
      <footer className="modal-foot">
        <button type="button" className="ghost-button" onClick={close} disabled={busy}>{t("home.projects.transferCancel")}</button>
        <button type="submit" className="send-button" disabled={busy || !email.trim()}>
          {busy ? <><RefreshCw size={13} className="spin"/> {t("home.projects.transferBusy")}</> : <><ArrowRightLeft size={13}/> {t("home.projects.transferSubmit")}</>}
        </button>
      </footer>
    </form>
  </div>, document.body);
}
