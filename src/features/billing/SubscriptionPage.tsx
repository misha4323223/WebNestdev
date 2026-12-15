import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Check, CreditCard, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import {
  balanceLabel,
  creditsLabel,
  dateLabel,
  getBilling,
  paymentNotice,
  planBasePriceFor,
  planCreditsFor,
  planDiscountFor,
  planFeatureFor,
  planPriceFor,
  rubLabel,
  updateAutoRenew,
  type BillingData,
  type PayPeriod,
  type PlanId,
  type PlanLimits,
} from "../../lib/billing-api";
import { activePlanId, chosenPlanId, isPendingChoice, planName, usePlanChoice } from "../../lib/plan-choice";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import { PlanDetail } from "./PlanDetail";
import { CreditTopUpDialog } from "./CreditTopUpDialog";
import { PaymentHistory } from "./PaymentHistory";
import { UsageOverview } from "./UsageOverview";

const faq: Array<{ question: MessageKey; answer: MessageKey }> = [
  { question: "billing.faq.q1", answer: "billing.faq.a1" },
  { question: "billing.faq.q2", answer: "billing.faq.a2" },
  { question: "billing.faq.q3", answer: "billing.faq.a3" },
  { question: "billing.faq.q4", answer: "billing.faq.a4" },
  { question: "billing.faq.q5", answer: "billing.faq.a5" },
];

const limitRows: Array<{ label: MessageKey; key: keyof PlanLimits }> = [
  { label: "billing.limit.projects", key: "projects" },
];
// Запуски и браузерные проверки — не отдельные шкалы тарифа: на платных тарифах расход
// ограничен кредитами, а браузерная проверка включается режимом на конкретный запуск. Поэтому
// в сравнении остаются только проекты, кредиты и цена.

/**
 * Separate page with the full description of every plan. It is a full-screen
 * view of the home experience: the home screen renders it instead of itself.
 */
export function SubscriptionPage({ onBack, selectedPlanId, onSelectPlan }: {
  onBack: () => void;
  selectedPlanId: PlanId | null;
  onSelectPlan: (plan: PlanId | null) => void;
}) {
  const [billing, setBilling] = useState<BillingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingRenew, setSavingRenew] = useState(false);
  const [topUpOpen, setTopUpOpen] = useState(false);
  // Период оплаты: карточки и сравнение показывают цену и кредиты выбранного периода.
  const [period, setPeriod] = useState<PayPeriod>("month");
  const [error, setError] = useState("");
  // The plan the user selected is what they want to move to, so it is named here too.
  const planChoice = usePlanChoice();
  const { t } = useI18n();

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { setBilling(await getBilling()); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // «Докупить кредиты» из боковой панели ведёт сразу к окну докупки, а не просто на тарифы.
  useEffect(() => {
    try {
      if (!localStorage.getItem("webnestdev.openCreditTopUp")) return;
      localStorage.removeItem("webnestdev.openCreditTopUp");
      setTopUpOpen(true);
    } catch {}
  }, []);

  // Действующий тариф — тот, что вернул сервер: выбор пользователя это пожелание, а не право.
  const currentPlanId = activePlanId(billing);
  const chosenId = chosenPlanId(planChoice);
  const chosenPending = isPendingChoice(planChoice, billing);
  const enabled = Boolean(billing?.paymentsEnabled);
  const subscription = billing?.subscription;
  const paid = currentPlanId !== "free" && Boolean(subscription?.renewsAt);
  const selectedPlan = selectedPlanId ? billing?.plans.find(plan => plan.id === selectedPlanId) : undefined;

  // Карточка открывает отдельный компактный экран: на нём описание, согласия и оплата.
  // Пока данные загружаются, страница не мигает обратно на общую сетку.
  if (selectedPlanId) {
    return <main className="subscription-page subscription-page-detail">
      <header className="subscription-top">
        <button className="ghost-button" onClick={() => onSelectPlan(null)}><ArrowLeft size={14}/> {t("billing.page.backAllPlans")}</button>
        <button className="ghost-button" onClick={onBack}>{t("billing.page.toHome")}</button>
      </header>
      {loading && <div className="modal-state plan-detail-loading"><RefreshCw size={14} className="spin"/> {t("billing.page.loadingPlan")}</div>}
      {error && <div className="settings-error subscription-error">{error}</div>}
      {billing && selectedPlan && <div className="plan-detail-shell">
        <PlanDetail key={selectedPlan.id} plan={selectedPlan} billing={billing} active={selectedPlan.id === currentPlanId} period={period} onPeriodChange={setPeriod} onTopUp={() => setTopUpOpen(true)}/>
      </div>}
      {billing && !selectedPlan && <div className="plan-detail-shell plan-detail-missing">
        <p>{t("billing.page.planGone")}</p>
        <button className="ghost-button" onClick={() => onSelectPlan(null)}>{t("billing.page.backToPlans")}</button>
      </div>}
      <CreditTopUpDialog open={topUpOpen} onClose={() => setTopUpOpen(false)} billing={billing} paid={paid}/>
    </main>;
  }

  async function toggleRenew(autoRenew: boolean) {
    setSavingRenew(true); setError("");
    try { await updateAutoRenew(autoRenew); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSavingRenew(false); }
  }

  return <main className="subscription-page">
    <header className="subscription-top">
      <button className="ghost-button" onClick={onBack}><ArrowLeft size={14}/> {t("billing.page.toHome")}</button>
      <span className="plan-pill">
        {enabled ? <><CreditCard size={12}/> {t("billing.page.payByCard")}</> : <><ShieldCheck size={12}/> {t("billing.page.paySoon")}</>}
      </span>
    </header>

    <section className="subscription-hero">
      <span className="eyebrow">{t("billing.page.eyebrow")}</span>
      <h1>{t("billing.page.title")}</h1>
      <p>{t("billing.page.lead", { min: creditsLabel(billing?.creditTopUp?.minCredits ?? 1_000), notice: paymentNotice(billing) })}</p>
      <div className="subscription-status">
        <div><span>{t("billing.page.currentPlan")}</span><strong>{billing?.plans.find(plan => plan.id === currentPlanId)?.name ?? "Старт"}</strong></div>
        <div><span>{paid ? t("billing.page.paidUntil") : t("billing.page.balance")}</span><strong>{paid ? dateLabel(subscription?.renewsAt ?? null) : balanceLabel(billing?.balance)}</strong></div>
      </div>
      {paid && billing?.credits && billing.credits.limit > 0 && <button
        type="button"
        className="ghost-button subscription-credit-link"
        onClick={() => setTopUpOpen(true)}
      ><Plus size={12}/> {t("billing.page.topUp")}</button>}
      {paid && subscription && <div className="account-toggle subscription-renew">
        <span>
          <strong>{t("billing.page.autoRenew")}</strong>
          <small>{subscription.autoRenew
            ? t("billing.page.renewOn", { amount: rubLabel(subscription.amountRub), date: dateLabel(subscription.renewsAt) })
            : t("billing.page.renewOff", { date: dateLabel(subscription.renewsAt) })}</small>
        </span>
        <span className="switch">
          <input
            type="checkbox"
            checked={subscription.autoRenew}
            disabled={savingRenew || (!subscription.autoRenew && !subscription.recurringAvailable)}
            onChange={event => void toggleRenew(event.target.checked)}
          />
          <span className="switch-track"><span className="switch-thumb"/></span>
        </span>
      </div>}
      {billing && chosenPending && <p className="account-muted subscription-status-text">{t("billing.page.chosen", { plan: planName(billing, chosenId) }) + (enabled ? t("billing.page.chosenPay") : t("billing.page.chosenLater"))}</p>}
    </section>

    {loading && <div className="modal-state"><RefreshCw size={14} className="spin"/> {t("billing.page.loadingPlans")}</div>}
    {error && <div className="settings-error subscription-error">{error}</div>}

    {billing && <>
      <section className="subscription-plans" id="subscription-plans">
        <div className="plan-period-toggle" role="group" aria-label={t("billing.period.label")}>
          <button type="button" className={period === "month" ? "active" : ""} aria-pressed={period === "month"} onClick={() => setPeriod("month")}>{t("billing.period.month")}</button>
          <button type="button" className={period === "year" ? "active" : ""} aria-pressed={period === "year"} onClick={() => setPeriod("year")}>{t("billing.period.year")}</button>
        </div>
        {billing.plans.map(plan => {
          const active = plan.id === currentPlanId;
          const chosen = chosenPending && chosenId === plan.id;
          return <button
            type="button"
            key={plan.id}
            className={"subscription-plan" + (plan.recommended ? " recommended" : "") + (active ? " active" : "") + (chosen ? " chosen" : "")}
            onClick={() => onSelectPlan(plan.id)}
            aria-label={t("billing.page.openPlanAria", { plan: plan.name })}
          >
            <div className="subscription-plan-head">
              {active
                ? <span className="plan-badge">{t("billing.badge.current")}</span>
                : chosen
                  ? <span className="plan-badge">{enabled ? t("billing.badge.chosen") : t("billing.badge.chosenSoon")}</span>
                  : plan.recommended ? <span className="plan-badge">{t("billing.badge.popular")}</span> : null}
              <h2>{plan.name}</h2>
              <span className="plan-tagline">{plan.description}</span>
              <div className="plan-price">
                {Boolean(planDiscountFor(plan, period)) && <s className="plan-price-old">{planBasePriceFor(plan, period)}</s>}
                {planPriceFor(plan, period)}<small>{plan.id === "free"
                  ? t("billing.price.forever")
                  : enabled ? t(period === "year" ? "billing.price.perYear" : "billing.price.perMonth") : t("billing.price.soon")}</small>
              </div>
            </div>
            <ul className="plan-feature-list">{[...plan.features].map(feature => planFeatureFor(feature, plan, period)).slice(0, 3).map(feature => <li key={feature}><Check size={13}/>{feature}</li>)}</ul>
            <span className="subscription-plan-open">{active ? t("billing.card.current") : t("billing.card.open")} <ArrowRight size={13}/></span>
          </button>;
        })}
      </section>

      <section className="subscription-compare">
        <div className="subscription-section-head"><span className="eyebrow">{t("billing.compare.eyebrow")}</span><h2>{t("billing.compare.title")}</h2></div>
        <div className="compare-scroll">
          <table>
            <thead>
              <tr><th>{t("billing.compare.feature")}</th>{billing.plans.map(plan => <th key={plan.id} className={plan.id === currentPlanId ? "current" : ""}>{plan.name}</th>)}</tr>
            </thead>
            <tbody>
              {limitRows.map(row => <tr key={row.key}>
                <th scope="row">{t(row.label)}</th>
                {billing.plans.map(plan => <td key={plan.id} className={plan.id === currentPlanId ? "current" : ""}>{plan.limits[row.key] ?? t("billing.compare.unlimited")}</td>)}
              </tr>)}
              <tr>
                <th scope="row">{t(period === "year" ? "billing.compare.agentCreditsYear" : "billing.compare.agentCredits")}</th>
                {billing.plans.map(plan => <td key={plan.id} className={plan.id === currentPlanId ? "current" : ""}>
                  {planCreditsFor(plan, period) ? creditsLabel(planCreditsFor(plan, period)) : t("billing.compare.byDailyLimit")}
                </td>)}
              </tr>
              <tr>
                <th scope="row">{t("billing.compare.price")}</th>
                {billing.plans.map(plan => <td key={plan.id} className={plan.id === currentPlanId ? "current" : ""}>
                  {Boolean(planDiscountFor(plan, period)) && <s className="plan-price-old">{planBasePriceFor(plan, period)}</s>}
                  {planPriceFor(plan, period)}{plan.id === "free" ? "" : t(period === "year" ? "billing.compare.perYear" : "billing.compare.perMonth")}
                </td>)}
              </tr>
            </tbody>
          </table>
        </div>
        <p className="account-muted">{t("billing.videoNote")}</p>
      </section>

      <section className="subscription-usage">
        <UsageOverview billing={billing} paid={paid} onTopUp={() => setTopUpOpen(true)}/>
      </section>

      {Boolean(billing.payments?.length) && <section className="subscription-payments">
        <PaymentHistory payments={billing.payments ?? []}/>
      </section>}
    </>}

    <section className="subscription-faq">
      <div className="subscription-section-head"><span className="eyebrow">{t("billing.faq.eyebrow")}</span><h2>{t("billing.faq.title")}</h2></div>
      <div className="faq-grid">{faq.map(item => <article key={item.question}><strong>{t(item.question)}</strong><p>{t(item.answer)}</p></article>)}</div>
    </section>    <section className="subscription-cta">
      <div><strong>{paid ? t("billing.cta.titlePaid") : t("billing.cta.titleChoose")}</strong><span>{paid ? t("billing.cta.paid") : enabled ? t("billing.cta.pay") : t("billing.cta.later")}</span></div>
      <div className="subscription-cta-actions">
        <button className="ghost-button" onClick={onBack}>{t("billing.cta.home")}</button>
        <button className="send-button subscription-cta-button" onClick={() => document.getElementById("subscription-plans")?.scrollIntoView({ behavior: "smooth", block: "start" })}>{t("billing.cta.toPlans")} <ArrowRight size={13}/></button>
      </div>
    </section>

    {/* Условия оплаты — рядом с тарифами, а не только в оферте: именно здесь человек
        решает платить. */}
    <section className="subscription-legal">
      <div>
        <span className="eyebrow">{t("billing.terms.eyebrow")}</span>
        <h2>{t("billing.terms.title")}</h2>
        <p>{t("billing.terms.text")}</p>
      </div>
      <nav aria-label={t("billing.legalNav")}>
        <a href="/legal/offer" target="_blank" rel="noopener noreferrer">{t("billing.legal.offer")} <ArrowRight size={12}/></a>
        <a href="/legal/payments" target="_blank" rel="noopener noreferrer">{t("billing.legal.payments")} <ArrowRight size={12}/></a>
        <a href="/legal/terms" target="_blank" rel="noopener noreferrer">{t("billing.legal.terms")} <ArrowRight size={12}/></a>
        <a href="/legal/privacy" target="_blank" rel="noopener noreferrer">{t("billing.legal.privacy")} <ArrowRight size={12}/></a>
        <a href="/legal/contacts" target="_blank" rel="noopener noreferrer">{t("billing.legal.contacts")} <ArrowRight size={12}/></a>
      </nav>
    </section>

    <p className="billing-disclaimer">{paymentNotice(billing)}</p>
  </main>;
}
