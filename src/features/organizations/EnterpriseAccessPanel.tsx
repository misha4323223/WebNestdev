import { useCallback, useEffect, useState, type FormEvent } from "react";
import { BadgeCheck, Ban, MailPlus, RefreshCw } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";
import {
  invitePlatformEnterpriseAccess,
  listPlatformEnterpriseAccess,
  resendPlatformEnterpriseAccess,
  revokePlatformEnterpriseAccess,
  type EnterpriseAccessItem,
} from "../../lib/enterprise-access-api";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Кабинет владельца: доступ к «Интерпрайзу» по почте.
 *
 * Доступ не подключает тариф: клиент получает письмо со ссылкой, входит,
 * открывает «Компании и отделы», сам выбирает «Интерпрайз» и выставляет счёт.
 * Здесь же — список выданных доступов, повторная отправка письма и отзыв.
 */
export function EnterpriseAccessPanel({ onNotice }: { onNotice: (message: string) => void }) {
  const { t, locale } = useI18n();
  const [items, setItems] = useState<EnterpriseAccessItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [link, setLink] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const data = await listPlatformEnterpriseAccess();
      setItems(data.items);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("org.owner.enterprise.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  function formatDate(value: string | null) {
    if (!value) return "—";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(parsed);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const address = email.trim();
    if (!EMAIL_PATTERN.test(address)) {
      setError(t("org.owner.enterprise.invalidEmail"));
      return;
    }
    setBusy("invite");
    try {
      const result = await invitePlatformEnterpriseAccess(address, note);
      setItems(result.items);
      setLink(result.link);
      setEmail("");
      setNote("");
      onNotice(t("org.owner.enterprise.sent", { email: result.item.email }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("org.owner.enterprise.failed"));
    } finally {
      setBusy("");
    }
  }

  async function resend(item: EnterpriseAccessItem) {
    setBusy("resend:" + item.id);
    setError("");
    try {
      const result = await resendPlatformEnterpriseAccess(item.id);
      setItems(result.items);
      setLink(result.link);
      onNotice(t("org.owner.enterprise.resent", { email: result.item.email }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("org.owner.enterprise.failed"));
    } finally {
      setBusy("");
    }
  }

  async function revoke(item: EnterpriseAccessItem) {
    if (!window.confirm(t("org.owner.enterprise.revokeConfirm", { email: item.email }))) return;
    setBusy("revoke:" + item.id);
    setError("");
    try {
      const result = await revokePlatformEnterpriseAccess(item.id);
      setItems(result.items);
      onNotice(t("org.owner.enterprise.revoked", { email: result.item.email }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("org.owner.enterprise.failed"));
    } finally {
      setBusy("");
    }
  }

  const statusLabel = (item: EnterpriseAccessItem) => {
    if (item.status === "accepted") return item.active ? t("org.owner.enterprise.status.accepted") : t("org.owner.enterprise.status.expiredAccess");
    if (item.status === "revoked") return t("org.owner.enterprise.status.revoked");
    return item.inviteExpired ? t("org.owner.enterprise.status.inviteExpired") : t("org.owner.enterprise.status.pending");
  };

  return <section className="owner-enterprise">
    <div className="owner-enterprise-head">
      <h2><MailPlus size={15}/> {t("org.owner.enterprise.title")}</h2>
      <p>{t("org.owner.enterprise.hint")}</p>
    </div>
    <form className="owner-enterprise-form" onSubmit={submit}>
      <label className="owner-enterprise-email"><span>{t("org.owner.enterprise.email")}</span>
        <input type="email" inputMode="email" value={email} onChange={event => setEmail(event.target.value)} placeholder={t("org.owner.enterprise.emailPlaceholder")} autoComplete="off" required />
      </label>
      <label className="owner-enterprise-note"><span>{t("org.owner.enterprise.note")}</span>
        <input value={note} onChange={event => setNote(event.target.value)} placeholder={t("org.owner.enterprise.notePlaceholder")} maxLength={300} autoComplete="off" />
      </label>
      <button type="submit" className="send-button" disabled={busy === "invite" || !email.trim()}>
        <BadgeCheck size={14}/> {busy === "invite" ? t("org.owner.enterprise.busy") : t("org.owner.enterprise.submit")}
      </button>
    </form>
    {error && <div className="org-alert org-alert-error owner-enterprise-alert" role="alert">{error}</div>}
    {link && <div className="owner-enterprise-link">
      <label><span>{t("org.owner.enterprise.linkLabel")}</span>
        <input readOnly value={link} onFocus={event => event.currentTarget.select()} aria-label={t("org.owner.enterprise.linkLabel")} />
      </label>
      <small>{t("org.owner.enterprise.linkHint")}</small>
    </div>}

    <div className="owner-enterprise-list-head">
      <strong>{t("org.owner.enterprise.listTitle")}</strong>
      <button type="button" className="ghost-button org-small" onClick={() => void load()} disabled={loading} title={t("org.owner.enterprise.listTitle")} aria-label={t("org.owner.enterprise.listTitle")}><RefreshCw size={12} className={loading ? "spin" : ""}/></button>
    </div>
    {loading && items.length === 0
      ? <p className="org-muted"><RefreshCw size={12} className="spin"/> {t("org.owner.enterprise.loading")}</p>
      : items.length === 0
        ? <p className="org-muted">{t("org.owner.enterprise.empty")}</p>
        : <ul className="owner-enterprise-list">{items.map(item => {
            const canResend = item.status === "pending";
            const canRevoke = item.status !== "revoked";
            return <li key={item.id} className={"owner-enterprise-row is-" + item.status}>
              <div className="owner-enterprise-row-main">
                <strong>{item.email}</strong>
                <span className={"org-badge owner-enterprise-badge is-" + (item.status === "accepted" && item.active ? "accepted" : item.status === "revoked" ? "revoked" : "pending")}>{statusLabel(item)}</span>
                <small>
                  {t("org.owner.enterprise.createdAt", { date: formatDate(item.createdAt) })}
                  {item.sentAt ? ` · ${t("org.owner.enterprise.sentAt", { date: formatDate(item.sentAt) })}` : ` · ${t("org.owner.enterprise.notSent")}`}
                  {item.acceptedAt ? ` · ${t("org.owner.enterprise.acceptedAt", { date: formatDate(item.acceptedAt) })}` : ""}
                  {item.status === "pending" ? ` · ${t("org.owner.enterprise.expiresAt", { date: formatDate(item.expiresAt) })}` : ""}
                </small>
                {item.note && <small className="owner-enterprise-note-text">{item.note}</small>}
              </div>
              <div className="owner-enterprise-row-actions">
                {canResend && <button type="button" className="ghost-button org-small" disabled={busy === "resend:" + item.id} onClick={() => void resend(item)}>
                  <MailPlus size={12}/> {busy === "resend:" + item.id ? t("org.owner.enterprise.resendBusy") : t("org.owner.enterprise.resend")}
                </button>}
                {canRevoke && <button type="button" className="ghost-button org-small owner-enterprise-revoke" disabled={busy === "revoke:" + item.id} onClick={() => void revoke(item)}>
                  <Ban size={12}/> {t("org.owner.enterprise.revoke")}
                </button>}
              </div>
            </li>;
          })}</ul>}
  </section>;
}
