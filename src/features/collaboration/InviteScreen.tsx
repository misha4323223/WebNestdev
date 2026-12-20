import { useEffect, useRef, useState } from "react";
import { ArrowRight, Link2, Loader2, TriangleAlert } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";
import { acceptCollaborationInvite } from "../../lib/collaboration-api";

/**
 * Экран принятия приглашения по ссылке `/invite/<token>`. Показывается после входа:
 * принимает приглашение, запоминает проект и открывает рабочую область. Токен живёт
 * только в адресе и сразу заменяется на `/home`, чтобы не оставаться в истории.
 */
export function InviteScreen({
  token,
  onAccepted,
  onHome,
}: {
  token: string;
  onAccepted: (projectId: string, projectName: string) => void;
  onHome: () => void;
}) {
  const { t } = useI18n();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const started = useRef<{ token: string; attempt: number } | null>(null);

  useEffect(() => {
    if (!token) return;
    if (started.current && started.current.token === token && started.current.attempt === attempt) return;
    started.current = { token, attempt };
    setBusy(true);
    setError("");
    // Одноразовый POST: не отменяем обработку ответа при повторном монтировании
    // (StrictMode в разработке запускает эффект дважды) — иначе успех терялся бы.
    void acceptCollaborationInvite(token)
      .then(result => {
        onAccepted(result.projectId, result.project?.name ?? "");
      })
      .catch(failure => {
        setError(failure instanceof Error ? failure.message : String(failure));
        setBusy(false);
      });
  }, [token, attempt, onAccepted]);

  return <main className="invite-screen">
    <section className="invite-card">
      <span className="invite-icon">{busy ? <Loader2 size={22} className="spin"/> : error ? <TriangleAlert size={22}/> : <Link2 size={22}/>}</span>
      <h1>{t(error ? "collaboration.inviteScreen.failedTitle" : "collaboration.inviteScreen.title")}</h1>
      {busy
        ? <p>{t("collaboration.inviteScreen.loading")}</p>
        : error
          ? <p className="invite-error" role="alert">{error}</p>
          : <p>{t("collaboration.inviteScreen.opening")}</p>}
      {!busy && error && <div className="invite-actions">
        <button className="send-button" onClick={() => setAttempt(value => value + 1)}>{t("collaboration.inviteScreen.retry")}</button>
        <button className="ghost-button" onClick={onHome}>{t("collaboration.inviteScreen.home")} <ArrowRight size={13}/></button>
      </div>}
    </section>
  </main>;
}
