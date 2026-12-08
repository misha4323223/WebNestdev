import { useEffect, useState } from "react";
import { useI18n } from "../../lib/i18n/use-i18n";

/**
 * Согласия перед оплатой — три отдельные, не проставленные заранее отметки.
 *
 * первая — на обработку персональных данных: по ч. 1 ст. 9 152-ФЗ (в редакции с 01.09.2025)
 * согласие не объединяется с другими документами, поэтому у него свой документ и своя отметка;
 * вторая — акцепт оферты и условий оплаты и возврата: без них договор не заключён;
 * третья — отдельное согласие на автопродление. По 376-ФЗ (в силе с 01.03.2026) онлайн-подписка
 * продлевается только по сознательному согласию человека, поэтому отметка необязательная и
 * снятая по умолчанию: без неё платёж разовый, а с ней в счёт попадает `Recurring=true` и у новой
 * подписки включается продление. Отключить продление можно в любой момент в личном кабинете —
 * это и есть «простой отказ», которого требует закон.
 *
 * Ссылки внутри label гасят всплытие: иначе нажатие «оферта» переключало бы галочку и человек
 * принимал условия, которых не читал.
 */
export type CheckoutConsentState = {
  /** Обе обязательные отметки стоят — кнопка оплаты активна. */
  ready: boolean;
  /** Отдельная отметка «продлевать автоматически»: её отсутствие оплату не блокирует. */
  autoRenew: boolean;
};

export function CheckoutConsent({ recurring, purpose = "subscription", onChange }: {
  recurring: boolean;
  /** Кредиты — разовая покупка: текст согласия не должен обещать месяц подписки. */
  purpose?: "subscription" | "credits";
  onChange: (state: CheckoutConsentState) => void;
}) {
  const [personalData, setPersonalData] = useState(false);
  const [terms, setTerms] = useState(false);
  const [autoRenew, setAutoRenew] = useState(false);
  const { t } = useI18n();

  useEffect(() => {
    onChange({ ready: personalData && terms, autoRenew: recurring && autoRenew });
  }, [personalData, terms, autoRenew, recurring, onChange]);

  const link = (href: string, text: string) => <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    onClick={event => event.stopPropagation()}
  >{text}</a>;

  return <div className="checkout-consent">
    <span className="eyebrow">{t("billing.consent.eyebrow")}</span>
    <label className="checkout-consent-row">
      <input type="checkbox" checked={personalData} onChange={event => setPersonalData(event.target.checked)}/>
      <span>
        {t("billing.consent.dataBefore")} {link("/legal/consent", t("billing.consent.dataLink"))} {t("billing.consent.dataMiddle")}
        {purpose === "credits" ? t("billing.consent.purposeCredits") : t("billing.consent.purposePlan")} {t("billing.consent.dataAfter")}{" "}
        {link("/legal/privacy", t("billing.consent.privacyLink"))}.
      </span>
    </label>
    <label className="checkout-consent-row">
      <input type="checkbox" checked={terms} onChange={event => setTerms(event.target.checked)}/>
      <span>
        {t("billing.consent.offerBefore")} {link("/legal/offer", t("billing.consent.offerLink"))} {t("billing.consent.and")} {link("/legal/payments", t("billing.consent.paymentsLink"))}.{" "}
        {purpose === "credits"
          ? t("billing.consent.creditsNote")
          : recurring
            ? t("billing.consent.autoNote")
            : t("billing.consent.oneTime")}
      </span>
    </label>
    {/* Отметка автопродления отдельная и необязательная: она не входит в условие готовности,
        потому что без неё оплата остаётся законной — просто разовой. */}
    {recurring && <label className="checkout-consent-row">
      <input type="checkbox" checked={autoRenew} onChange={event => setAutoRenew(event.target.checked)}/>
      <span>
        {t("billing.consent.autoTitle")}
      </span>
    </label>}
    <small className="checkout-consent-note">{t("billing.consent.robokassa")}</small>
  </div>;
}
