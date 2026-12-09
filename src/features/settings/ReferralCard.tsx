import { useEffect, useState } from "react";
import { Check, Copy, Gift } from "lucide-react";
import { useI18n } from "../../lib/i18n/use-i18n";
import { getReferral, type ReferralSummary } from "../../lib/referrals-api";

/**
 * Рефералка в биллинге: личная ссылка, кнопка «копировать» и итоги.
 *
 * Награда приходит после первой оплаты приглашённого, а не после регистрации — это написано
 * рядом, чтобы человек не ждал кредитов сразу. Числа приходят с сервера: интерфейс не хранит
 * сумму у себя.
 */
export function ReferralCard() {
  const { t } = useI18n();
  const [data, setData] = useState<ReferralSummary | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    void getReferral().then(result => { if (alive) setData(result); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  if (!data) return null;
  const link = window.location.origin + "/?ref=" + encodeURIComponent(data.code);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Буфер обмена может быть закрыт браузером: ссылку тогда выделяют в поле вручную.
    }
  };

  return <div className="account-referral">
    <span className="eyebrow"><Gift size={12}/> {t("account.referral.eyebrow")}</span>
    <h3>{t("account.referral.title")}</h3>
    <p className="account-muted">{t("account.referral.desc", { inviter: data.inviterCredits, invited: data.invitedCredits })}</p>
    <div className="account-referral-link">
      <input value={link} readOnly aria-label={t("account.referral.title")} onFocus={event => event.target.select()}/>
      <button type="button" className="ghost-button" onClick={() => void copy()}>
        {copied ? <><Check size={13}/> {t("account.referral.copied")}</> : <><Copy size={13}/> {t("account.referral.copy")}</>}
      </button>
    </div>
    <p className="account-muted">{t("account.referral.stats", { invited: data.invited, paid: data.paid, credits: data.creditsEarned })}</p>
  </div>;
}
