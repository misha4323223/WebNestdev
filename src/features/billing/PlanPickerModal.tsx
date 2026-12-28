import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, CreditCard, RefreshCw, Sparkles, X } from "lucide-react";
import { dateLabel, getBilling, paymentNotice, type BillingData, type PlanId } from "../../lib/billing-api";
import { activePlanId, chosenPlanId, isPendingChoice, planName, usePlanChoice } from "../../lib/plan-choice";
import { isInvoicePlan } from "../../lib/plan-price";

import { useI18n } from "../../lib/i18n/use-i18n";
import { PlanIncludes } from "./PlanIncludes";
import { startPlanIncludes } from "../../lib/plan-includes";
/**
 * Выбор тарифа. Здесь остаются только карточки: нажатие открывает отдельный
 * компактный экран тарифа, где внизу стоят согласия и кнопка оплаты. Так галочки
 * не приходится искать под сеткой, а описание не дублируется в двух местах.
 */
export function PlanPickerModal({ open, onClose, onChoosePlan }: {
  open: boolean;
  onClose: () => void;
  onChoosePlan: (plan: PlanId) => void;
}) {
  const { t } = useI18n();
  const [billing, setBilling] = useState<BillingData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Callback is kept in a ref so the open effect does not re-run on every render.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const planChoice = usePlanChoice();

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError(""); setLoading(true);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") closeRef.current(); };
    window.addEventListener("keydown", onKey);
    void getBilling()
      .then(data => { if (active) setBilling(data); })
      .catch(e => { if (active) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (active) setLoading(false); });
    return () => {
      active = false;
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!open) return null;

  const enabled = Boolean(billing?.paymentsEnabled);
  const current = activePlanId(billing);
  const chosenId = chosenPlanId(planChoice);
  const chosenPending = isPendingChoice(planChoice, billing);

  return <div className="modal-backdrop" role="presentation" onMouseDown={() => closeRef.current()}>
    <section className="modal plan-modal" role="dialog" aria-modal="true" aria-label={t("billing.picker.aria")} onMouseDown={event => event.stopPropagation()}>
      <header className="modal-head">
        <div>
          <span className="eyebrow">{t("billing.picker.eyebrow")}</span>
          <h2>{t("billing.picker.title")}</h2>
        </div>
        <button className="icon-button" onClick={() => closeRef.current()} aria-label={t("billing.topup.close")} title={t("billing.topup.close")}><X size={16}/></button>
      </header>

      <div className="modal-body">
        <p className="modal-lead">{t("billing.picker.lead", { notice: paymentNotice(billing) })}</p>

        {loading && <div className="modal-state"><RefreshCw size={14} className="spin"/> {t("billing.picker.loading")}</div>}

        {billing && <>
          <div className={"subscription-current" + (current === "free" ? " has-includes" : "")}>
            <div><span>{t("billing.page.currentPlan")}</span><strong>{planName(billing, current)}</strong></div>
            <span className="plan-pill">
              {enabled ? <><CreditCard size={12}/> {t("billing.page.payByCard")}</> : <><Sparkles size={12}/> {t("billing.page.paySoon")}</>}
            </span>
            {current === "free" && <div className="subscription-current-includes">
              <span>{t("billing.page.startIncludes")}</span>
              <PlanIncludes features={startPlanIncludes(billing)}/>
            </div>}
          </div>
          <p className="account-muted">{billing.subscription?.renewsAt
            ? t("billing.picker.until", { date: dateLabel(billing.subscription.renewsAt) })
            : enabled
              ? t("billing.picker.payNow")
              : t("billing.picker.payLater")}</p>

          <div className="plan-grid">
            {billing.plans.filter(plan => plan.id !== "free").map(plan => {
              const active = plan.id === current;
              const chosen = chosenPending && chosenId === plan.id;
              return <div key={plan.id} className="plan-card-wrap">
                <button
                  type="button"
                  className={"plan-card plan-card-select plan-card-compact" + (active ? " selected" : "") + (chosen ? " chosen" : "")}
                  onClick={() => onChoosePlan(plan.id)}
                  aria-label={t("billing.page.openPlanAria", { plan: plan.name })}
                >
                  <div className="plan-card-head">
                    <div><strong>{plan.name}</strong><small>{plan.description}</small></div>
                    <span className="plan-card-price">
                      {isInvoicePlan(plan.id)
                        ? <b>{t("billing.price.byInvoice")}</b>
                        : <>{Boolean(plan.discountPercent)&&<s>{plan.basePriceLabel}</s>}<b>{plan.priceLabel}</b></>}
                    </span>
                  </div>
                  {active
                    ? <span className="plan-badge">{t("billing.badge.current")}</span>
                    : chosen
                      ? <span className="plan-badge">{enabled ? t("billing.badge.chosen") : t("billing.badge.chosenSoon")}</span>
                      : plan.recommended ? <span className="plan-badge">{t("billing.badge.popular")}</span> : null}
                  <ul>{plan.features.slice(0, 3).map(feature => <li key={feature}><Check size={12}/>{feature}</li>)}</ul>
                  <span className="plan-card-open">{active ? t("billing.card.current") : t("billing.card.open")} <ArrowRight size={12}/></span>
                </button>
                {plan.id === "enterprise" && <a className="plan-card-contact" href={`mailto:nestdev@mail.ru?subject=${encodeURIComponent(t("billing.plan.salesSubject", { plan: plan.name }))}`}>{t("billing.plan.salesContact")}</a>}
              </div>;
            })}
          </div>
        </>}

        {error && <div className="settings-error">{error}</div>}
      </div>

      <footer className="modal-foot">
        <span className="account-muted modal-foot-note">{t("billing.picker.hint")}</span>
        <button className="send-button" onClick={() => closeRef.current()}>{t("billing.picker.done")}</button>
      </footer>
    </section>
  </div>;
}
