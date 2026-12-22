import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Ban, CheckCircle2, CreditCard, FileText, Receipt, Send, XCircle } from "lucide-react";
import type { MessageKey } from "../../lib/i18n/messages";
import { legalPath } from "../../lib/legal";
import { useI18n } from "../../lib/i18n/use-i18n";
import {
  cancelOrganizationInvoice,
  claimOrganizationInvoice,
  createOrganizationInvoice,
  type CompanyBilling,
  type OrgInvoice,
} from "../../lib/organizations-api";
import { InvoiceDocument } from "./InvoiceDocument";

const INN_PATTERN = /^\d{10}(\d{2})?$/;
const BUYER_STORAGE_KEY = "nestdev.company.buyer.v1";

function shortDate(value: string | null | undefined, locale: string): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", { day: "numeric", month: "short", year: "numeric" }).format(parsed);
}

function invoiceStage(invoice: OrgInvoice): "issued" | "claimed" | "paid" | "canceled" {
  if (invoice.status === "issued" && invoice.paymentClaimedAt) return "claimed";
  return invoice.status;
}

function priceFor(plan: CompanyBilling["plans"][number] | undefined, period: "month" | "year"): number {
  if (!plan) return 0;
  if (period === "year") return plan.yearlyPriceRub > 0 ? plan.yearlyPriceRub : plan.monthlyPriceRub * 12;
  return plan.monthlyPriceRub;
}

const emptyBuyer = {
  legalName: "",
  inn: "",
  kpp: "",
  buyerAddress: "",
  buyerSignatory: "",
};

type Buyer = typeof emptyBuyer;

function loadBuyer(): Buyer {
  if (typeof window === "undefined") return emptyBuyer;
  try {
    const raw = window.localStorage.getItem(BUYER_STORAGE_KEY);
    if (!raw) return emptyBuyer;
    const parsed = JSON.parse(raw) as Partial<Buyer>;
    return {
      legalName: typeof parsed.legalName === "string" ? parsed.legalName : "",
      inn: typeof parsed.inn === "string" ? parsed.inn : "",
      kpp: typeof parsed.kpp === "string" ? parsed.kpp : "",
      buyerAddress: typeof parsed.buyerAddress === "string" ? parsed.buyerAddress : "",
      buyerSignatory: typeof parsed.buyerSignatory === "string" ? parsed.buyerSignatory : "",
    };
  } catch {
    return emptyBuyer;
  }
}

function rememberBuyer(value: Buyer) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(BUYER_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Приватный режим или переполненное хранилище: просто не запоминаем реквизиты.
  }
}

export function CompanyBillingSection({
  orgId,
  billing,
  invoices,
  canManage,
  onChanged,
  onNotice,
  onError,
}: {
  orgId: string;
  billing: CompanyBilling;
  invoices: OrgInvoice[];
  canManage: boolean;
  onChanged: () => Promise<void> | void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const { t, locale } = useI18n();
  const [planId, setPlanId] = useState(billing.plans[0]?.id ?? "");
  const [period, setPeriod] = useState<"month" | "year">("month");
  const [buyer, setBuyer] = useState<Buyer>(loadBuyer);
  const [buyerOpen, setBuyerOpen] = useState(() => !loadBuyer().legalName);
  const [busy, setBusy] = useState("");
  const [doc, setDoc] = useState<{ invoice: OrgInvoice; kind: "invoice" | "act" } | null>(null);

  useEffect(() => {
    if (billing.plans.length === 0) { setPlanId(""); return; }
    setPlanId(current => billing.plans.some(plan => plan.id === current) ? current : billing.plans[0].id);
  }, [billing.plans]);

  const selectedPlan = useMemo(() => billing.plans.find(plan => plan.id === planId), [billing.plans, planId]);
  const amount = priceFor(selectedPlan, period);
  const missingSeller = !billing.sellerReady;
  const noPlans = billing.plans.length === 0;
  const canSubmit = canManage && billing.canCreateInvoice && Boolean(selectedPlan) && amount > 0
    && buyer.legalName.trim().length >= 2 && INN_PATTERN.test(buyer.inn.trim()) && /^(\d{9})?$/.test(buyer.kpp.trim());

  const statusDescription = useMemo(() => {
    switch (billing.status) {
      case "pilot": return t("org.billing.desc.pilot");
      case "active": return t("org.billing.desc.active");
      case "expiring": return t("org.billing.desc.expiring", { date: shortDate(billing.paidUntil, locale) });
      case "grace": return t("org.billing.desc.grace", { date: shortDate(billing.graceUntil, locale) });
      case "overdue": return t("org.billing.desc.overdue", { date: shortDate(billing.readonlyUntil, locale) });
      case "blocked": return t("org.billing.desc.blocked");
      case "unpaid": return t("org.billing.desc.unpaid");
    }
  }, [billing, locale, t]);

  async function submitInvoice(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy("invoice");
    try {
      await createOrganizationInvoice(orgId, {
        planId,
        period,
        legalName: buyer.legalName.trim(),
        inn: buyer.inn.trim(),
        kpp: buyer.kpp.trim(),
        buyerAddress: buyer.buyerAddress.trim(),
        buyerSignatory: buyer.buyerSignatory.trim(),
      });
      rememberBuyer(buyer);
      await onChanged();
      onNotice(t("org.billing.created"));
    } catch (error) {
      onError(error instanceof Error ? error.message : t("org.billing.createFailed"));
    } finally {
      setBusy("");
    }
  }

  async function claimInvoice(invoice: OrgInvoice) {
    if (!window.confirm(t("org.billing.claimConfirm", { number: invoice.number }))) return;
    setBusy("claim:" + invoice.id);
    try {
      await claimOrganizationInvoice(orgId, invoice.id);
      await onChanged();
      onNotice(t("org.billing.claimed"));
    } catch (error) {
      onError(error instanceof Error ? error.message : t("org.billing.claimFailed"));
    } finally {
      setBusy("");
    }
  }

  async function cancelInvoice(invoice: OrgInvoice) {
    if (!window.confirm(t("org.billing.cancelConfirm", { number: invoice.number }))) return;
    setBusy("cancel:" + invoice.id);
    try {
      await cancelOrganizationInvoice(orgId, invoice.id);
      await onChanged();
      onNotice(t("org.billing.canceled"));
    } catch (error) {
      onError(error instanceof Error ? error.message : t("org.billing.cancelFailed"));
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="bill-board" id="company-billing">
      <div className={"bill-hero bill-tone-" + billing.status}>
        <div className="bill-hero-main">
          <span className="bill-eyebrow"><CreditCard size={12}/> {t("org.billing.eyebrow")}</span>
          <div className="bill-title-row">
            <h2>{t(`org.billing.status.${billing.status}` as MessageKey)}</h2>
            {billing.daysLeft !== null && billing.accessMode === "full" && (
              <span className="bill-days">{t("org.billing.daysLeftShort", { days: Math.max(0, billing.daysLeft) })}</span>
            )}
          </div>
          <p>{statusDescription}</p>
        </div>
        <div className="bill-until">
          <span>{t("org.billing.until")}</span>
          <strong>{shortDate(billing.paidUntil, locale)}</strong>
        </div>
      </div>

      <div className="bill-facts">
        <div><span>{t("org.owner.plan")}</span><strong>{billing.planName}</strong></div>
        <div><span>{t("org.billing.factSeats")}</span><strong>{billing.seats}</strong></div>
        <div><span>{t("org.billing.factProjects")}</span><strong>{billing.projectsLimit > 0 ? billing.projectsLimit : t("org.billing.unlimited")}</strong></div>
        <div><span>{t("org.billing.factGrace")}</span><strong>{billing.graceDays}</strong></div>
      </div>

      {billing.accessMode !== "full" && (
        <div className="bill-warning" role="alert">
          {billing.accessMode === "readonly" ? <Ban size={14}/> : <XCircle size={14}/>}
          <span>{billing.accessMode === "readonly" ? t("org.billing.warning.readonly") : t("org.billing.warning.blocked")}</span>
        </div>
      )}

      <div className="bill-layout">
        <div className="bill-col">
          {canManage && (
            <p className="bill-offer">{t("org.billing.contractHint")} <a href={legalPath("offer")} target="_blank" rel="noopener noreferrer">{t("org.billing.contract")}</a></p>
          )}

          {canManage && !noPlans && !missingSeller && (
            <form className="bill-create" onSubmit={submitInvoice}>
              <div className="bill-block-title"><span className="bill-step">1</span> {t("org.billing.choosePlan")}</div>
              <div className="bill-plans" role="radiogroup" aria-label={t("org.billing.choosePlan")}>
                {billing.plans.map(plan => {
                  const yearPrice = plan.yearlyPriceRub > 0 ? plan.yearlyPriceRub : plan.monthlyPriceRub * 12;
                  const active = plan.id === planId;
                  return (
                    <button
                      type="button"
                      key={plan.id}
                      role="radio"
                      aria-checked={active}
                      className={"bill-plan" + (active ? " active" : "")}
                      onClick={() => setPlanId(plan.id)}
                    >
                      <span className="bill-plan-radio"/>
                      <span className="bill-plan-body">
                        <span className="bill-plan-top">
                          <strong>{plan.name}</strong>
                          <span className="bill-plan-price">{plan.monthlyPriceRub > 0 ? t("org.billing.monthPrice", { price: plan.monthlyPriceRub.toLocaleString("ru-RU") }) : t("org.billing.priceUnknown")}</span>
                        </span>
                        {plan.description && <span className="bill-plan-desc">{plan.description}</span>}
                        <span className="bill-plan-meta">
                          {t("org.billing.planMeta", {
                            seats: plan.seats,
                            projects: plan.projects > 0 ? t("org.billing.projectsCount", { count: plan.projects }) : t("org.billing.projectsUnlimitedShort"),
                          })}
                          {yearPrice > 0 ? ` · ${t("org.billing.yearPrice", { price: yearPrice.toLocaleString("ru-RU") })}` : ""}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="bill-period-row">
                <div className="bill-seg" role="group" aria-label={t("org.billing.period")}>
                  <button type="button" className={period === "month" ? "active" : ""} onClick={() => setPeriod("month")}>{t("org.billing.period.month")}</button>
                  <button type="button" className={period === "year" ? "active" : ""} onClick={() => setPeriod("year")}>{t("org.billing.period.year")}</button>
                </div>
                <div className="bill-total">
                  <span>{t("org.billing.total")}</span>
                  <strong>{amount > 0 ? `${amount.toLocaleString("ru-RU")} ₽` : t("org.billing.priceUnknown")}</strong>
                </div>
              </div>

              <details className="bill-buyer" open={buyerOpen} onToggle={event => setBuyerOpen(event.currentTarget.open)}>
                <summary>
                  <span className="bill-step">2</span>
                  {t("org.billing.buyerToggle")}
                  <em>{buyer.legalName.trim() || t("org.billing.buyerSummaryEmpty")}</em>
                </summary>
                <div className="bill-buyer-grid">
                  <label className="bill-span-2">{t("org.billing.legalName")}
                    <input value={buyer.legalName} onChange={event => setBuyer(current => ({ ...current, legalName: event.target.value }))} placeholder={t("org.billing.legalPlaceholder")} maxLength={200} minLength={2} required/>
                  </label>
                  <label>{t("org.billing.inn")}
                    <input value={buyer.inn} onChange={event => setBuyer(current => ({ ...current, inn: event.target.value }))} inputMode="numeric" pattern="\d{10}(\d{2})?" title={t("org.billing.innHint")} maxLength={12} required/>
                  </label>
                  <label>{t("org.billing.kpp")}
                    <input value={buyer.kpp} onChange={event => setBuyer(current => ({ ...current, kpp: event.target.value }))} inputMode="numeric" pattern="\d{9}" title={t("org.billing.kppHint")} maxLength={9}/>
                  </label>
                  <label className="bill-span-2">{t("org.billing.address")}
                    <input value={buyer.buyerAddress} onChange={event => setBuyer(current => ({ ...current, buyerAddress: event.target.value }))} maxLength={300} placeholder={t("org.billing.addressPlaceholder")}/>
                  </label>
                  <label className="bill-span-2">{t("org.billing.signatory")}
                    <input value={buyer.buyerSignatory} onChange={event => setBuyer(current => ({ ...current, buyerSignatory: event.target.value }))} maxLength={160} placeholder={t("org.billing.signatoryPlaceholder")}/>
                  </label>
                </div>
                <p className="bill-buyer-hint">{t("org.billing.buyerSavedHint")}</p>
              </details>

              <div className="bill-submit-row">
                <button type="submit" className="send-button account-save bill-submit" disabled={!canSubmit || busy === "invoice"}>
                  <FileText size={13}/> {busy === "invoice" ? t("org.billing.creating") : t("org.billing.create")}
                </button>
              </div>
            </form>
          )}

          {canManage && missingSeller && <div className="bill-empty bill-warn">{t("org.billing.noSeller")}</div>}
          {canManage && noPlans && <div className="bill-empty">{t("org.billing.noPlans")}</div>}
        </div>

        <div className="bill-col bill-invoices">
          <div className="bill-invoices-head">
            <div className="bill-block-title"><Receipt size={14}/> {t("org.billing.invoices")} <span className="bill-count">{invoices.length}</span></div>
          </div>

          {invoices.length === 0 ? (
            <div className="bill-empty">
              <strong>{t("org.billing.emptyTitle")}</strong>
              <p>{t("org.billing.emptyText")}</p>
              <ol className="bill-steps">
                <li><span>1</span>{t("org.billing.step1")}</li>
                <li><span>2</span>{t("org.billing.step2")}</li>
                <li><span>3</span>{t("org.billing.step3")}</li>
              </ol>
            </div>
          ) : (
            <div className="bill-inv-list">
              {invoices.map(item => {
                const stage = invoiceStage(item);
                return (
                  <article key={item.id} className={"bill-inv bill-inv-" + stage}>
                    <div className="bill-inv-head">
                      <div className="bill-inv-id">
                        <strong>№ {item.number}</strong>
                        <span className={"org-badge org-invoice-" + stage}>{t(`org.invoices.status.${stage}` as MessageKey)}</span>
                      </div>
                      <strong className="bill-inv-amount">{item.amountRub.toLocaleString("ru-RU")} ₽</strong>
                    </div>
                    <div className="bill-inv-meta">{item.legalName} · ИНН {item.inn}{item.kpp ? ` · КПП ${item.kpp}` : ""}</div>
                    {item.description && <div className="bill-inv-desc">{item.description}</div>}
                    {stage === "claimed" && <div className="bill-inv-note claimed"><Send size={11}/> {t("org.billing.claimHint")}</div>}
                    {item.status === "paid" && item.actNumber && (
                      <div className="bill-inv-note ok"><CheckCircle2 size={12}/> {t("org.billing.actLine", { number: item.actNumber, date: shortDate(item.actDate, locale) })}</div>
                    )}
                    {item.status === "paid" && (item.receiptNumber
                      ? <div className="bill-inv-note ok"><CheckCircle2 size={12}/> {t("org.billing.receiptLine", { number: item.receiptNumber, date: shortDate(item.receiptIssuedAt, locale) })}</div>
                      : <div className="bill-inv-note">{t("org.billing.receiptPending")}</div>)}
                    {item.paymentReference && <div className="bill-inv-meta">{t("org.billing.paymentRefLine", { reference: item.paymentReference })}</div>}
                    <div className="bill-inv-actions">
                      <button type="button" className="ghost-button org-small" onClick={() => setDoc({ invoice: item, kind: "invoice" })}>
                        <FileText size={12}/> {t("org.billing.openInvoice")}
                      </button>
                      {item.status === "paid" && item.actNumber && (
                        <button type="button" className="ghost-button org-small" onClick={() => setDoc({ invoice: item, kind: "act" })}>
                          <FileText size={12}/> {t("org.billing.openAct")}
                        </button>
                      )}
                      <span className="bill-inv-spacer"/>
                      {stage === "issued" && (
                        <>
                          <button type="button" className="ghost-button org-small" disabled={busy === "cancel:" + item.id} onClick={() => void cancelInvoice(item)}>
                            {t("org.billing.cancel")}
                          </button>
                          <button type="button" className="send-button account-save org-small" disabled={busy === "claim:" + item.id} onClick={() => void claimInvoice(item)}>
                            <Send size={12}/> {busy === "claim:" + item.id ? t("org.billing.claimBusy") : t("org.billing.claim")}
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {doc && <InvoiceDocument invoice={doc.invoice} kind={doc.kind} onClose={() => setDoc(null)}/>}
    </section>
  );
}
