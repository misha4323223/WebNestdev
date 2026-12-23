import { useState, type FormEvent } from "react";
import { CalendarClock, CheckCircle2, ChevronRight, Coins, FileText, FolderGit2, Receipt, Send, Users } from "lucide-react";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import {
  confirmPlatformInvoice,
  extendPlatformOrganization,
  grantPlatformOrganizationCredits,
  setPlatformInvoiceReceipt,
  type OrgInvoice,
  type OwnerConsoleData,
  type OwnerConsolePayload,
  type OwnerOrganization,
} from "../../lib/organizations-api";
import { InvoiceDocument } from "./InvoiceDocument";
import { formatOrgBytes } from "./CompanyBillingSection";
import { paidAfterPilot, pilotSeats, summarizePilots } from "./pilot-view";

function shortDate(value: string | null | undefined, locale: string): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", { day: "numeric", month: "short", year: "numeric" }).format(parsed);
}

function dateTime(value: string | null | undefined, locale: string): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(parsed);
}

function invoiceStage(invoice: OrgInvoice): "issued" | "claimed" | "paid" | "canceled" {
  if (invoice.status === "issued" && invoice.paymentClaimedAt) return "claimed";
  return invoice.status;
}

function toConsoleData(payload: OwnerConsolePayload): OwnerConsoleData {
  return {
    settings: payload.settings,
    sellerReady: payload.sellerReady,
    sellerMissingFields: payload.sellerMissingFields,
    sellerDefaults: payload.sellerDefaults,
    sellerSourceNote: payload.sellerSourceNote,
    organizations: payload.organizations,
    publicPlans: payload.publicPlans,
  };
}

export function OwnerCompaniesList({
  data,
  onData,
  onNotice,
  onError,
}: {
  data: OwnerConsoleData;
  onData: (next: OwnerConsoleData) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState("");
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [receipts, setReceipts] = useState<Record<string, string>>({});
  const [extendDays, setExtendDays] = useState<Record<string, string>>({});
  const [extendNotes, setExtendNotes] = useState<Record<string, string>>({});
  const [grantCredits, setGrantCredits] = useState<Record<string, string>>({});
  const [grantNotes, setGrantNotes] = useState<Record<string, string>>({});
  const [doc, setDoc] = useState<{ invoice: OrgInvoice; kind: "invoice" | "act" } | null>(null);
  const fmt = (value: number) => value.toLocaleString(locale === "ru" ? "ru-RU" : "en-US");

  async function confirmPayment(event: FormEvent, org: OwnerOrganization, invoice: OrgInvoice) {
    event.preventDefault();
    setBusy("confirm:" + invoice.id);
    try {
      const payload = await confirmPlatformInvoice(org.organization.id, invoice.id, refs[invoice.id] ?? "");
      onData(toConsoleData(payload));
      setRefs(current => ({ ...current, [invoice.id]: "" }));
      onNotice(t("org.owner.confirmed"));
    } catch (error) {
      onError(error instanceof Error ? error.message : t("org.owner.confirmFailed"));
    } finally {
      setBusy("");
    }
  }

  async function saveReceipt(event: FormEvent, org: OwnerOrganization, invoice: OrgInvoice) {
    event.preventDefault();
    const value = (receipts[invoice.id] ?? "").trim();
    if (value.length < 2) return;
    setBusy("receipt:" + invoice.id);
    try {
      const payload = await setPlatformInvoiceReceipt(org.organization.id, invoice.id, value);
      onData(toConsoleData(payload));
      setReceipts(current => ({ ...current, [invoice.id]: "" }));
      onNotice(t("org.owner.receiptSaved"));
    } catch (error) {
      onError(error instanceof Error ? error.message : t("org.owner.receiptFailed"));
    } finally {
      setBusy("");
    }
  }

  async function extendAccess(event: FormEvent, org: OwnerOrganization) {
    event.preventDefault();
    const id = org.organization.id;
    const days = Number(extendDays[id] ?? "14");
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      onError(t("org.owner.extendFailed"));
      return;
    }
    setBusy("extend:" + id);
    try {
      const payload = await extendPlatformOrganization(id, days, extendNotes[id] ?? "");
      onData(toConsoleData(payload));
      setExtendNotes(current => ({ ...current, [id]: "" }));
      onNotice(t("org.owner.extendDone"));
    } catch (error) {
      onError(error instanceof Error ? error.message : t("org.owner.extendFailed"));
    } finally {
      setBusy("");
    }
  }

  async function grantCreditsHandler(event: FormEvent, org: OwnerOrganization) {
    event.preventDefault();
    const id = org.organization.id;
    const amount = Number(grantCredits[id] ?? "");
    if (!Number.isInteger(amount) || amount < 1 || amount > 1_000_000) {
      onError(t("org.owner.grantFailed"));
      return;
    }
    setBusy("credits:" + id);
    try {
      const payload = await grantPlatformOrganizationCredits(id, amount, grantNotes[id] ?? "");
      onData(toConsoleData(payload));
      setGrantCredits(current => ({ ...current, [id]: "" }));
      setGrantNotes(current => ({ ...current, [id]: "" }));
      onNotice(t("org.owner.grantDone"));
    } catch (error) {
      onError(error instanceof Error ? error.message : t("org.owner.grantFailed"));
    } finally {
      setBusy("");
    }
  }

  const pilots = summarizePilots(data.organizations);

  return (
    <>
      {data.organizations.length === 0 && <div className="bill-empty"><strong>{t("org.owner.companiesEmpty")}</strong></div>}
      {pilots.total > 0 && <div className="owner-pilot-summary">
        <Users size={12}/>
        <span>{t("org.owner.pilotSummary", { active: pilots.active, finished: pilots.finished, converted: pilots.converted, participants: pilots.participants })}</span>
      </div>}
      <div className="owner-org-list">
        {data.organizations.map((org, index) => {
          const id = org.organization.id;
          const membersLine = org.members.map(member => member.email || member.userId).join(", ");
          const projectsLine = org.projects.map(project => project.name).join(", ");
          const pendingCount = org.invoices.filter(item => item.status === "issued" && item.paymentClaimedAt).length;
          const open = openMap[id] ?? (index === 0 || pendingCount > 0);
          return (
            <article key={id} className={"owner-org" + (open ? " is-open" : "") + (pendingCount > 0 ? " has-pending" : "")}>
              <button type="button" className="owner-org-summary" aria-expanded={open} onClick={() => setOpenMap(current => ({ ...current, [id]: !open }))}>
                <span className="owner-org-caret"><ChevronRight size={14}/></span>
                <span className="owner-org-title">
                  <strong>{org.organization.name}</strong>
                  <em>{t("org.owner.owner")}: {org.ownerEmail ?? "—"} · {t("org.owner.created")}: {shortDate(org.organization.createdAt, locale)}</em>
                </span>
                <span className="owner-org-chips">
                  {pendingCount > 0 && <span className="org-badge org-invoice-claimed">{t("org.owner.pendingBadge", { count: pendingCount })}</span>}
                  <span className={"org-badge org-billing-badge-" + org.billing.status}>{t(`org.billing.status.${org.billing.status}` as MessageKey)}</span>
                </span>
                <span className="owner-org-facts">
                  <span><CalendarClock size={11}/>{shortDate(org.organization.paidUntil, locale)}</span>
                  <span><Users size={11}/>{org.membersCount}</span>
                  <span><FolderGit2 size={11}/>{org.projectsCount}</span>
                  <span title={t("org.owner.creditsLine", { used: fmt(org.usage.credits.used), limit: fmt(org.usage.credits.limit), left: fmt(org.usage.credits.remaining) })}><Coins size={11}/>{fmt(org.usage.credits.remaining)}</span>
                </span>
              </button>

              {open && <div className="owner-org-body">
                <div className="owner-org-cols">
                  <div className="owner-meta">
                    <span><CalendarClock size={12}/> {t("org.owner.plan")}: <strong>{org.billing.planName}</strong></span>
                    <span>{t("org.owner.paidUntil")}: <strong>{shortDate(org.organization.paidUntil, locale)}</strong>{org.billing.daysLeft !== null && org.billing.accessMode === "full" ? ` · ${t("org.billing.daysLeft", { days: Math.max(0, org.billing.daysLeft) })}` : ""}</span>
                    <span>{org.billing.seats > 0 ? t("org.billing.seats", { count: org.billing.seats }) : t("org.billing.seatsUnlimited")} · {org.billing.projectsLimit > 0 ? t("org.billing.projectsLimit", { count: org.billing.projectsLimit }) : t("org.billing.projectsUnlimited")} · {t("org.usage.level", { level: t(`org.usage.level.${org.usage.level}` as MessageKey) })}</span>
                    <span><Coins size={12}/> {t("org.owner.creditsLine", { used: fmt(org.usage.credits.used), limit: fmt(org.usage.credits.limit), left: fmt(org.usage.credits.remaining) })}</span>
                    <span>{t("org.owner.usageLine", { used: formatOrgBytes(org.usage.storage.usedBytes, locale), limit: formatOrgBytes(org.usage.storage.limitBytes, locale) })}</span>
                    {org.pilot && <span><CalendarClock size={12}/> {t("org.owner.pilot")}: {t(org.pilot.status === "active" ? "org.owner.pilotActive" : "org.owner.pilotFinished", { date: shortDate(org.pilot.endsAt, locale), department: org.pilot.department })} · {t("org.owner.pilotParticipants", { used: org.membersCount, limit: pilotSeats(org) })}{org.pilot.status === "finished" ? ` · ${paidAfterPilot(org) ? t("org.owner.pilotConverted", { plan: org.billing.planName }) : t("org.owner.pilotNotConverted")}` : ""}</span>}
                    <div className="owner-meta-grid">
                      <span><Users size={12}/> {t("org.owner.members")}: {org.membersCount}{membersLine ? ` — ${membersLine}` : ""}</span>
                      <span><FolderGit2 size={12}/> {t("org.owner.projects")}: {org.projectsCount}{projectsLine ? ` — ${projectsLine}` : ""}</span>
                      <span>{t("org.owner.lastLogin")}: {org.activity.lastLoginAt ? dateTime(org.activity.lastLoginAt, locale) : t("org.owner.never")}</span>
                      <span>{t("org.owner.lastProject")}: {org.activity.lastProjectUpdatedAt ? dateTime(org.activity.lastProjectUpdatedAt, locale) : t("org.owner.never")}</span>
                      <span>{t("org.owner.lastAudit")}: {org.activity.lastAuditAt ? dateTime(org.activity.lastAuditAt, locale) : t("org.owner.never")}</span>
                    </div>
                  </div>

                  <form className="owner-extend" onSubmit={event => void extendAccess(event, org)}>
                    <div className="owner-extend-title">{t("org.owner.extend")}</div>
                    <div className="owner-extend-fields">
                      <label>{t("org.owner.extendDays")}
                        <input type="number" min={1} max={365} step={1} value={extendDays[id] ?? "14"} onChange={event => setExtendDays(current => ({ ...current, [id]: event.target.value }))} required/>
                      </label>
                      <label>{t("org.owner.extendNote")}
                        <input value={extendNotes[id] ?? ""} onChange={event => setExtendNotes(current => ({ ...current, [id]: event.target.value }))} maxLength={200}/>
                      </label>
                    </div>
                    <button type="submit" className="ghost-button org-small" disabled={busy === "extend:" + id}>{t("org.owner.extend")}</button>
                  </form>
                </div>

                <form className="owner-credits" onSubmit={event => void grantCreditsHandler(event, org)}>
                  <span className="owner-credits-title"><Coins size={12}/> {t("org.owner.grantTitle")}</span>
                  <input type="number" min={1} max={1000000} step={1} value={grantCredits[id] ?? ""} onChange={event => setGrantCredits(current => ({ ...current, [id]: event.target.value }))} placeholder={t("org.owner.grantAmount")} aria-label={t("org.owner.grantAmount")} required/>
                  <input value={grantNotes[id] ?? ""} onChange={event => setGrantNotes(current => ({ ...current, [id]: event.target.value }))} placeholder={t("org.owner.grantNote")} aria-label={t("org.owner.grantNote")} maxLength={200}/>
                  <button type="submit" className="ghost-button org-small" disabled={busy === "credits:" + id || !(grantCredits[id] ?? "").trim()}>{t("org.owner.grant")}</button>
                </form>

                <div className="owner-org-invoices">
                  <h4><Receipt size={13}/> {t("org.owner.invoices")} <span className="bill-count">{org.invoices.length}</span></h4>
                  {org.invoices.length === 0
                    ? <p className="org-muted">{t("org.owner.invoicesEmpty")}</p>
                    : <div className="owner-inv-list">{org.invoices.map(item => {
                        const stage = invoiceStage(item);
                        const canConfirm = stage === "issued" || stage === "claimed";
                        return (
                          <div key={item.id} className={"owner-inv owner-inv-" + stage}>
                            <div className="owner-inv-head">
                              <div className="owner-inv-title">
                                <strong>№ {item.number}</strong>
                                <span className={"org-badge org-invoice-" + stage}>{t(`org.owner.status.${stage}` as MessageKey)}</span>
                                <em>{item.legalName} · ИНН {item.inn}{item.kpp ? ` · КПП ${item.kpp}` : ""}</em>
                              </div>
                              <strong className="owner-inv-amount">{item.amountRub.toLocaleString("ru-RU")} ₽</strong>
                            </div>
                            <div className="owner-inv-meta">
                              <span>{item.planName || item.planId || t("org.billing.planFallback")}{item.seats > 0 ? ` · ${item.period === "year" ? t("org.billing.period.year") : t("org.billing.period.month")} · ${t("org.billing.seats", { count: item.seats })}` : ""}</span>
                              {item.description && <span>{item.description}</span>}
                              {stage === "issued" && <span>{t("org.owner.notClaimed")}</span>}
                              {stage === "claimed" && <span className="org-billing-claimline">{t("org.owner.claimLine", { date: dateTime(item.paymentClaimedAt, locale) })}</span>}
                              {item.status === "paid" && item.actNumber && <span className="org-act"><CheckCircle2 size={11}/> {t("org.billing.actLine", { number: item.actNumber, date: shortDate(item.actDate, locale) })}</span>}
                              {item.receiptNumber && <span className="org-act"><CheckCircle2 size={11}/> {t("org.owner.receiptLine", { number: item.receiptNumber, date: shortDate(item.receiptIssuedAt, locale) })}</span>}
                              {item.paymentReference && <span>{t("org.billing.paymentRefLine", { reference: item.paymentReference })}</span>}
                            </div>
                            <div className="owner-inv-actions">
                              <button type="button" className="ghost-button org-small" onClick={() => setDoc({ invoice: item, kind: "invoice" })}>
                                <FileText size={12}/> {t("org.owner.openInvoice")}
                              </button>
                              {item.status === "paid" && item.actNumber && <button type="button" className="ghost-button org-small" onClick={() => setDoc({ invoice: item, kind: "act" })}>
                                <FileText size={12}/> {t("org.owner.openAct")}
                              </button>}
                              {canConfirm && <form className="owner-confirm" onSubmit={event => void confirmPayment(event, org, item)}>
                                <input value={refs[item.id] ?? ""} onChange={event => setRefs(current => ({ ...current, [item.id]: event.target.value }))} placeholder={t("org.owner.paymentRef")} maxLength={200} aria-label={t("org.owner.paymentRef")}/>
                                <button type="submit" className="send-button account-save org-small" disabled={busy === "confirm:" + item.id}>
                                  <Send size={12}/> {busy === "confirm:" + item.id ? t("org.owner.confirming") : t("org.owner.confirm")}
                                </button>
                              </form>}
                              {item.status === "paid" && <form className="owner-confirm" onSubmit={event => void saveReceipt(event, org, item)}>
                                <input value={receipts[item.id] ?? ""} onChange={event => setReceipts(current => ({ ...current, [item.id]: event.target.value }))} placeholder={t("org.owner.receiptNumber")} maxLength={100} required aria-label={t("org.owner.receiptNumber")}/>
                                <button type="submit" className="ghost-button org-small" disabled={busy === "receipt:" + item.id || (receipts[item.id] ?? "").trim().length < 2}>
                                  {t("org.owner.receiptSave")}
                                </button>
                              </form>}
                            </div>
                          </div>
                        );
                      })}</div>}
                </div>
              </div>}
            </article>
          );
        })}
      </div>
      {doc && <InvoiceDocument invoice={doc.invoice} kind={doc.kind} onClose={() => setDoc(null)}/>}
    </>
  );
}
