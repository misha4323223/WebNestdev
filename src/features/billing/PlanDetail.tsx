import { useState } from "react";
import { Check, CreditCard, RefreshCw, ShieldCheck } from "lucide-react";
import {
  dateLabel,
  paymentNotice,
  startCheckout,
  type BillingData,
  type Plan,
} from "../../lib/billing-api";
import { writePlanChoice } from "../../lib/plan-choice";
import { CheckoutConsent, type CheckoutConsentState } from "./CheckoutConsent";

import { useI18n } from "../../lib/i18n/use-i18n";
/**
 * Компактный экран одного тарифа. Согласия и кнопка оплаты стоят внизу, сразу под
 * описанием: на обзорной сетке их больше нет, поэтому человек не ищет галочки между
 * карточками. Сумма и ссылка на оплату по-прежнему приходят с сервера.
 */
export function PlanDetail({ plan, billing, active, onTopUp }: {
  plan: Plan;
  billing: BillingData;
  active: boolean;
  /** Активный тариф нельзя купить повторно, но кредиты докупить можно. */
  onTopUp?: () => void;
}) {
  const { t } = useI18n();
  const [consent, setConsent] = useState<CheckoutConsentState>({ ready: false, autoRenew: false });
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState(false);
  const enabled = Boolean(billing.paymentsEnabled);
  const recurring = Boolean(billing.subscription?.recurringAvailable);
  const paidPlan = plan.id !== "free";
  const subscription = billing.subscription;
  const activePaid = active && paidPlan;
  const activeUntil = activePaid ? subscription?.renewsAt ?? null : null;

  async function pay() {
    if (!consent.ready) {
      setError(t("billing.plan.consentRequired"));
      return;
    }
    setPaying(true);
    setError("");
    try {
      const checkout = await startCheckout(plan.id as "pro" | "team", consent.autoRenew);
      writePlanChoice(plan.id);
      window.location.assign(checkout.paymentUrl);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setPaying(false);
    }
  }

  /** Пока оплата не подключена, выбор сохраняется и включится вместе с ней. */
  function choose() {
    writePlanChoice(plan.id);
    setChosen(true);
  }

  return <article className="plan-detail">
    <header className="plan-detail-head">
      <div className="plan-detail-badges">
        {active ? <span className="plan-badge">{t("billing.badge.current")}</span> : plan.recommended ? <span className="plan-badge">{t("billing.badge.popular")}</span> : <span className="plan-badge">{t("billing.badge.plan")}</span>}
        {chosen && !active && <span className="plan-badge chosen-badge">{t("billing.plan.chosenSoonBadge")}</span>}
      </div>
      <div className="plan-detail-title">
        <div>
          <h1>{plan.name}</h1>
          {plan.description !== plan.tagline && <p className="plan-detail-tagline">{plan.tagline}</p>}
          <p className="plan-detail-description">{plan.description}</p>
        </div>
        <div className="plan-detail-price">
          {Boolean(plan.discountPercent) && <s>{plan.basePriceLabel}</s>}
          <strong>{plan.priceLabel}</strong>
          <small>{paidPlan ? t("billing.price.perMonth") : t("billing.price.forever")}</small>
        </div>
      </div>
      {plan.audience && <p className="plan-detail-audience">{plan.audience}</p>}
      {active && subscription?.renewsAt && <div className="plan-detail-subscription">
        <ShieldCheck size={13}/>
        <span>{subscription.autoRenew ? t("billing.plan.subscriptionAuto") : t("billing.plan.subscriptionManual")}{t("billing.plan.activeUntil", { date: dateLabel(subscription.renewsAt) })}</span>
      </div>}
    </header>

    <div className="plan-detail-body">
      <ul className="plan-feature-list">
        {plan.features.map(feature => <li key={feature}><Check size={13}/>{feature}</li>)}
      </ul>
      {plan.details.length > 0 && <details className="plan-detail-more">
        <summary>{t("billing.plan.details")}</summary>
        <ul className="plan-detail-list">{plan.details.map(detail => <li key={detail}>{detail}</li>)}</ul>
      </details>}
    </div>

    <div className="plan-detail-checkout">
      {activePaid ? <div className="plan-detail-active">
        <ShieldCheck size={15}/>
        <div>
          <strong>{t("billing.plan.activeTitle", { plan: plan.name })}</strong>
          <span>{activeUntil ? t("billing.plan.activePaid", { date: dateLabel(activeUntil) }) : t("billing.plan.activePeriod")}{t("billing.plan.activeTail")}</span>
        </div>
        {onTopUp && <button type="button" className="ghost-button" onClick={onTopUp}>{t("billing.plan.topUp")}</button>}
      </div> : paidPlan && enabled ? <>
        <CheckoutConsent recurring={recurring} onChange={setConsent}/>
        {error && <div className="settings-error">{error}</div>}
        <button type="button" className="send-button plan-pay-button" onClick={() => void pay()} disabled={paying || !consent.ready} title={consent.ready ? undefined : t("billing.plan.consentTitle")}>
          {paying
            ? <><RefreshCw size={13} className="spin"/> {t("billing.plan.opening")}</>
            : <><CreditCard size={14}/> {t("billing.plan.pay", { price: plan.priceLabel })}</>}
        </button>
        <p className="checkout-consent-note">{t("billing.plan.checkoutNote")}</p>
      </> : paidPlan ? <>
        {error && <div className="settings-error">{error}</div>}
        <button type="button" className="plan-action plan-select-button" onClick={choose} disabled={chosen}>
          {chosen ? t("billing.plan.chosenSoonBadge") : t("billing.plan.choose")}
        </button>
        <p className="checkout-consent-note">{paymentNotice(billing)}</p>
      </> : <div className="plan-detail-free">
        <ShieldCheck size={14}/>
        <span>{active ? t("billing.plan.currentHint") : t("billing.plan.freeAlways")}</span>
      </div>}
    </div>
  </article>;
}
