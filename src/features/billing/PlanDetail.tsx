import { useEffect, useState } from "react";
import { Check, CreditCard, RefreshCw, ShieldCheck } from "lucide-react";
import {
  dateLabel,
  paymentNotice,
  planFeatureFor,
  previewPromoCode,
  rubLabel,
  startCheckout,
  type BillingData,
  type PayPeriod,
  type Plan,
  type PromoPreview,
} from "../../lib/billing-api";
import { AUTO_RENEW_UI } from "../../lib/billing-ui";
import { writePlanChoice } from "../../lib/plan-choice";
import { planBasePriceText, planDiscountText, planPriceText } from "../../lib/plan-price";
import { reachGoalAndRedirect } from "../../lib/analytics";
import { CheckoutConsent, type CheckoutConsentState } from "./CheckoutConsent";

import { useI18n } from "../../lib/i18n/use-i18n";
/**
 * Компактный экран одного тарифа. Согласия и кнопка оплаты стоят внизу, сразу под
 * описанием: на обзорной сетке их больше нет, поэтому человек не ищет галочки между
 * карточками. Сумма и ссылка на оплату по-прежнему приходят с сервера.
 */
export function PlanDetail({ plan, billing, active, period = "month", onPeriodChange, onTopUp }: {
  plan: Plan;
  billing: BillingData;
  active: boolean;
  /** Выбранный период оплаты: цена, кредиты и счёт считаются по нему. */
  period?: PayPeriod;
  onPeriodChange?: (period: PayPeriod) => void;
  /** Активный тариф нельзя купить повторно, но кредиты докупить можно. */
  onTopUp?: () => void;
}) {
  const { t } = useI18n();
  const [consent, setConsent] = useState<CheckoutConsentState>({ ready: false, autoRenew: false });
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState(false);
  const [promoCode, setPromoCode] = useState("");
  const [promo, setPromo] = useState<PromoPreview | null>(null);
  const [promoBusy, setPromoBusy] = useState(false);
  const [promoError, setPromoError] = useState("");
  const enabled = Boolean(billing.paymentsEnabled);
  const recurring = AUTO_RENEW_UI && Boolean(billing.subscription?.recurringAvailable);
  const paidPlan = plan.id !== "free";
  // «Бизнес» продаётся через отдел продаж, по счёту: оплаты картой у него нет.
  const salesLed = plan.id === "enterprise";
  const subscription = billing.subscription;
  const activePaid = active && paidPlan;
  const activeUntil = activePaid ? subscription?.renewsAt ?? null : null;

  // Токен предпросмотра привязан к тарифу: при переходе на другой тариф старый код нужно
  // проверить заново, иначе сервер отклонит счёт как устаревший.
  useEffect(() => {
    // `plan.id` — сама причина сброса: токен предпросмотра действителен только для своего тарифа.
    void plan.id;
    setPromo(null);
    setPromoCode("");
    setPromoError("");
  }, [plan.id]);

  async function pay() {
    if (!consent.ready) {
      setError(t("billing.plan.consentRequired"));
      return;
    }
    setPaying(true);
    setError("");
    try {
      const checkout = await startCheckout(plan.id as "pro" | "team", consent.autoRenew, promo?.token, period);
      writePlanChoice(plan.id);
      reachGoalAndRedirect("checkout_started", checkout.paymentUrl);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setPaying(false);
    }
  }

  /** Предпросмотр ничего не резервирует: код занимает лимит только выставленный счёт. */
  async function applyPromo() {
    const value = promoCode.trim();
    if (!value) return;
    setPromoBusy(true);
    setPromoError("");
    try {
      setPromo(await previewPromoCode(value, plan.id as "pro" | "team"));
    } catch (failure) {
      setPromo(null);
      setPromoError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPromoBusy(false);
    }
  }

  function clearPromo() {
    setPromo(null);
    setPromoCode("");
    setPromoError("");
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
          {salesLed
            ? <strong>{t("billing.price.byInvoice")}</strong>
            : <>{Boolean(planDiscountText(plan, period)) && <s>{planBasePriceText(plan, period)}</s>}
              <strong>{planPriceText(plan, period)}</strong>
              <small>{paidPlan ? t(period === "year" ? "billing.price.perYear" : "billing.price.perMonth") : t("billing.price.forever")}</small></>}
        </div>
      </div>
      {paidPlan && !salesLed && onPeriodChange && <div className="plan-period-toggle plan-period-toggle-detail" role="group" aria-label={t("billing.period.label")}>
        <button type="button" className={period === "month" ? "active" : ""} aria-pressed={period === "month"} onClick={() => onPeriodChange("month")}>{t("billing.period.month")}</button>
        <button type="button" className={period === "year" ? "active" : ""} aria-pressed={period === "year"} onClick={() => onPeriodChange("year")}>{t("billing.period.year")}</button>
      </div>}
      {plan.audience && <p className="plan-detail-audience">{plan.audience}</p>}
      {active && subscription?.renewsAt && <div className="plan-detail-subscription">
        <ShieldCheck size={13}/>
        <span>{AUTO_RENEW_UI
          ? <>{subscription.autoRenew ? t("billing.plan.subscriptionAuto") : t("billing.plan.subscriptionManual")}{t("billing.plan.activeUntil", { date: dateLabel(subscription.renewsAt) })}</>
          : t("billing.plan.subscriptionActive", { date: dateLabel(subscription.renewsAt) })}</span>
      </div>}
    </header>

    <div className="plan-detail-body">
      <ul className="plan-feature-list">
        {[...plan.features].map(feature => planFeatureFor(feature, plan, period)).map(feature => <li key={feature}><Check size={13}/>{feature}</li>)}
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
      </div> : paidPlan && salesLed ? <div className="plan-detail-sales">
        <a className="send-button plan-pay-button" href={`mailto:nestdev@mail.ru?subject=${encodeURIComponent(t("billing.plan.salesSubject", { plan: plan.name }))}`}>
          <CreditCard size={14}/> {t("billing.plan.salesContact")}
        </a>
      </div> : paidPlan && enabled ? <>
        {/* Промокод считается от месячной цены, поэтому при годовой оплате поле скрыто: сумма
            в нём разошлась бы со счётом. */}
        {period === "month" && <div className="promo-box">
          {promo ? <div className="promo-applied">
            <div>
              <strong>{t("billing.promo.applied", { code: promo.codeHint, percent: String(promo.discountPercent) })}</strong>
              <span>{t("billing.promo.amount", { amount: rubLabel(promo.amount) })}</span>
              {promo.savings === 0 && <span>{t("billing.promo.noSavings")}</span>}
            </div>
            <button type="button" className="ghost-button" onClick={clearPromo}>{t("billing.promo.remove")}</button>
          </div> : <div className="promo-row">
            <input
              className="promo-input"
              value={promoCode}
              onChange={event => { setPromoCode(event.target.value); setPromoError(""); }}
              onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void applyPromo(); } }}
              placeholder={t("billing.promo.placeholder")}
              aria-label={t("billing.promo.label")}
              maxLength={64}
              autoComplete="off"
              spellCheck={false}
            />
            <button type="button" className="ghost-button" onClick={() => void applyPromo()} disabled={promoBusy || !promoCode.trim()}>
              {promoBusy ? t("billing.promo.checking") : t("billing.promo.apply")}
            </button>
          </div>}
          {promoError && <div className="settings-error promo-error">{promoError}</div>}
        </div>}
        <CheckoutConsent recurring={recurring} onChange={setConsent}/>
        {error && <div className="settings-error">{error}</div>}
        <button type="button" className="send-button plan-pay-button" onClick={() => void pay()} disabled={paying || !consent.ready} title={consent.ready ? undefined : t("billing.plan.consentTitle")}>
          {paying
            ? <><RefreshCw size={13} className="spin"/> {t("billing.plan.opening")}</>
            : <><CreditCard size={14}/> {t("billing.plan.pay", { price: promo && period === "month" ? rubLabel(promo.amount) : planPriceText(plan, period) })}</>}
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
