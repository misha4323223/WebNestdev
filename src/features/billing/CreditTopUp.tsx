import { useState } from "react";
import { CreditCard, RefreshCw, ShieldCheck, X } from "lucide-react";
import {
  creditPriceRub,
  creditsLabel,
  paymentStatusLabel,
  rubLabel,
  shortDayLabel,
  startCreditCheckout,
  type BillingData,
} from "../../lib/billing-api";
import { reachGoalAndRedirect } from "../../lib/analytics";
import { CheckoutConsent, type CheckoutConsentState } from "./CheckoutConsent";

import { useI18n } from "../../lib/i18n/use-i18n";
/**
 * Докупка кредитов сверх месячного лимита тарифа.
 *
 * Человек вводит любое количество от серверного минимума; цену за 1000 кредитов задаёт админка,
 * а итоговую сумму считает сервер. Клиент показывает ту же оценку, но оплата всегда идёт по
 * сумме из ответа `/api/billing/credits/checkout`, поэтому подменить цену запросом нельзя.
 * Докупленные кредиты не сгорают, поэтому блок показывает их отдельно от месячной шкалы.
 */
export function CreditTopUp({ billing, paid, compact = false, onClose }: {
  billing: BillingData;
  paid: boolean;
  compact?: boolean;
  /** В окне докупки форма закрывается крестиком, не выходя из кабинета. */
  onClose?: () => void;
}) {
  const { t } = useI18n();
  const topUp = billing.creditTopUp;
  const purchases = billing.creditPurchases ?? [];
  const minCredits = topUp?.minCredits ?? 1_000;
  const maxCredits = topUp?.maxCredits ?? 100_000;
  const [rawCredits, setRawCredits] = useState(String(minCredits));
  const [consent, setConsent] = useState<CheckoutConsentState>({ ready: false, autoRenew: false });
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState("");
  const purchased = billing.credits?.purchased ?? 0;
  const enabled = Boolean(billing.paymentsEnabled);

  const credits = Number(rawCredits);
  const hasValue = rawCredits.trim() !== "" && Number.isSafeInteger(credits);
  const tooFew = hasValue && credits < minCredits;
  const tooMany = hasValue && credits > maxCredits;
  const valid = Boolean(topUp) && hasValue && !tooFew && !tooMany;
  const amount = topUp && valid ? creditPriceRub(credits, topUp.pricePer1000Rub) : 0;
  const amountHint = !hasValue
    ? t("billing.topup.enter")
    : tooFew
      ? t("billing.topup.min", { min: creditsLabel(minCredits) })
      : tooMany
        ? t("billing.topup.max", { max: creditsLabel(maxCredits) })
        : t("billing.topup.count", { count: creditsLabel(credits) });

  async function pay() {
    if (!topUp) {
      setError(t("billing.topup.unavailableSettings"));
      return;
    }
    if (!valid) {
      setError(t("billing.topup.outOfRange"));
      return;
    }
    if (!consent.ready) {
      setError(t("billing.plan.consentRequired"));
      return;
    }
    setPaying(true);
    setError("");
    try {
      const checkout = await startCreditCheckout(credits);
      reachGoalAndRedirect("checkout_started", checkout.paymentUrl);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setPaying(false);
    }
  }

  return <section id="credit-topup" className={"credit-topup" + (compact ? " compact" : "")}>
    <div className="credit-topup-head">
      <div>
        <span className="eyebrow">{t("billing.topup.eyebrow")}</span>
        <h2>{t("billing.topup.title")}</h2>
        <p>{topUp
          ? t("billing.topup.lead", { min: creditsLabel(minCredits), price: topUp.pricePer1000Label })
          : t("billing.topup.leadUnavailable")}</p>
      </div>
      {(paid || onClose) && <div className="credit-topup-head-side">
        {paid && <div className="credit-topup-balance">
          <span>{t("billing.topup.bought")}</span>
          <strong>{creditsLabel(purchased)}</strong>
          <small>{t("billing.topup.neverExpire")}</small>
        </div>}
        {onClose && <button type="button" className="icon-button credit-topup-close" onClick={onClose} aria-label={t("billing.topup.close")} title={t("billing.topup.close")}><X size={16}/></button>}
      </div>}
    </div>

    {!paid
      ? <div className="credit-topup-locked">
          <ShieldCheck size={15}/>
          <div>
            <strong>{t("billing.topup.paidOnly")}</strong>
            <span>{t("billing.topup.paidOnlyText")}</span>
          </div>
        </div>
      : !enabled
        ? <div className="credit-topup-locked">
            <ShieldCheck size={15}/>
            <div>
              <strong>{t("billing.topup.paySoon")}</strong>
              <span>{t("billing.topup.paySoonText")}</span>
            </div>
          </div>
        : !topUp
          ? <div className="credit-topup-locked"><ShieldCheck size={15}/><div><span>{t("billing.topup.lockedInline")}</span></div></div>
          : <>
              <div className="credit-topup-form">
                <label className="credit-topup-amount" htmlFor="credit-amount">
                  <span>{t("billing.topup.howMany")}</span>
                  <div className="credit-topup-amount-row">
                    <input
                      id="credit-amount"
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete="off"
                      aria-describedby="credit-amount-hint"
                      aria-invalid={tooFew || tooMany}
                      value={rawCredits}
                      onChange={event => {
                        setRawCredits(event.target.value.replace(/\D/g, ""));
                        setError("");
                      }}
                    />
                    <em>{t("billing.topup.creditsUnit")}</em>
                  </div>
                  <small id="credit-amount-hint" className={tooFew || tooMany ? "warning" : ""}>{amountHint}</small>
                </label>
                <div className="credit-topup-total">
                  <span>{t("billing.topup.toPay")}</span>
                  <strong>{valid ? rubLabel(amount) : "—"}</strong>
                  <small>{valid ? t("billing.topup.forCredits", { count: creditsLabel(credits) }) : t("billing.topup.pricePer1000")}</small>
                </div>
              </div>

              <CheckoutConsent purpose="credits" recurring={false} onChange={setConsent}/>
              {error && <div className="settings-error credit-topup-error" role="alert">{error}</div>}
              <button
                type="button"
                className="send-button credit-topup-pay"
                disabled={paying || !consent.ready || !valid}
                onClick={() => void pay()}
              >
                {paying
                  ? <><RefreshCw size={13} className="spin"/> {t("billing.plan.opening")}</>
                  : <><CreditCard size={14}/> {t("billing.topup.buy", { summary: valid ? t("billing.topup.count", { count: creditsLabel(credits) }) + " · " + rubLabel(amount) : t("billing.topup.buyBare") })}</>}
              </button>
              <p className="checkout-consent-note">{t("billing.topup.checkoutNote")}</p>
            </>}

    {purchases.length > 0 && <details className="credit-topup-history">
      <summary>{t("billing.topup.history")} <span>{purchases.length}</span></summary>
      <div className="billing-payments">
        {purchases.slice(0, 6).map(purchase => <div className="billing-payment" key={purchase.invId}>
          <div>
            <strong>{t("billing.topup.historyRow", { credits: creditsLabel(purchase.credits), amount: rubLabel(purchase.amount) })}</strong>
            <small>{t("billing.topup.invoice", { id: purchase.invId, date: shortDayLabel(purchase.createdAt.slice(0, 10)) })}</small>
          </div>
          <span className={"billing-payment-status " + purchase.status}>{paymentStatusLabel(purchase.status)}</span>
        </div>)}
      </div>
    </details>}
  </section>;
}
