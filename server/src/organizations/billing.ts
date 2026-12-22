import { createNotification } from "../account/notification-store.js";
import { notifyCompanyInvoiceClaimed, notifyCompanyInvoiceConfirmed } from "../push/events.js";
import {
  activePlans,
  getCompanyBillingSettings,
  isSellerReady,
  periodMonths,
  planById,
  priceForPlan,
  sellerMissingFields,
  type CompanyPlan,
  type CompanySeller,
} from "./billing-settings.js";
import {
  addDaysIso,
  companyBillingSummary,
  extendedPaidUntil,
  type CompanyBillingSummary,
} from "./billing-state.js";
import {
  appendOrgAudit,
  claimOrgInvoicePayment,
  createOrgInvoice,
  getOrgPilot,
  getOrganization,
  listOrgInvoices,
  listOrgMembers,
  markOrgInvoicePaid,
  setOrgInvoiceReceipt,
  startOrgPilot,
  updateOrganizationBilling,
} from "./store.js";
import type { Organization, OrganizationInvoice, OrganizationPilot } from "./types.js";

export class BillingError extends Error {
  constructor(message: string, readonly statusCode: number, readonly code: string) {
    super(message);
    this.name = "BillingError";
  }
}

/** Режим доступа к проектам компании для проверок в collaboration/access. */
export async function organizationAccessMode(orgId: string): Promise<"full" | "readonly" | "billing_only"> {
  const [org, settings] = await Promise.all([getOrganization(orgId), getCompanyBillingSettings()]);
  if (!org) return "billing_only";
  return companyBillingSummary(org, settings).accessMode;
}

export type CompanyBillingView = CompanyBillingSummary & {
  sellerReady: boolean;
  canCreateInvoice: boolean;
  plans: Array<Pick<CompanyPlan, "id" | "name" | "description" | "monthlyPriceRub" | "yearlyPriceRub" | "seats" | "projects">>;
};

export async function companyBillingView(org: Organization): Promise<CompanyBillingView> {
  const settings = await getCompanyBillingSettings();
  const summary = companyBillingSummary(org, settings);
  const sellerReady = isSellerReady(settings.seller);
  const plans = activePlans(settings).map(plan => ({
    id: plan.id,
    name: plan.name,
    description: plan.description,
    monthlyPriceRub: plan.monthlyPriceRub,
    yearlyPriceRub: plan.yearlyPriceRub,
    seats: plan.seats,
    projects: plan.projects,
  }));
  return {
    ...summary,
    sellerReady,
    canCreateInvoice: sellerReady && plans.some(plan => plan.monthlyPriceRub > 0),
    plans,
  };
}

export type CreateInvoiceInput = {
  planId: string;
  period: "month" | "year";
  legalName: string;
  inn: string;
  kpp: string;
  buyerAddress: string;
  buyerSignatory: string;
  actor: { id: string; email: string };
};

export async function createCompanyInvoice(org: Organization, input: CreateInvoiceInput): Promise<OrganizationInvoice> {
  const settings = await getCompanyBillingSettings();
  const missing = sellerMissingFields(settings.seller);
  if (missing.length) {
    throw new BillingError(`Счёт пока нельзя выставить: владелец платформы не заполнил реквизиты продавца (${missing.join(", ")}).`, 409, "SELLER_NOT_CONFIGURED");
  }
  const plan = planById(settings, input.planId);
  if (!plan || !plan.active) throw new BillingError("Тариф не найден или отключён.", 400, "PLAN_NOT_FOUND");
  const amountRub = priceForPlan(plan, input.period);
  if (amountRub <= 0) throw new BillingError("Для этого тарифа не задана цена. Обратитесь к владельцу платформы.", 409, "PLAN_PRICE_NOT_SET");
  const months = periodMonths(input.period);
  const periodLabel = input.period === "year" ? "12 месяцев" : "1 месяц";
  const description = `${plan.name}: доступ к NestDev для компании, ${periodLabel}, ${plan.seats} ${plan.seats === 1 ? "место" : "мест"}`;
  const invoice = await createOrgInvoice({
    orgId: org.id,
    legalName: input.legalName.trim(),
    inn: input.inn.trim(),
    kpp: input.kpp.trim(),
    buyerAddress: input.buyerAddress.trim(),
    buyerSignatory: input.buyerSignatory.trim(),
    amountRub,
    description,
    planId: plan.id,
    planName: plan.name,
    period: input.period,
    periodMonths: months,
    seats: plan.seats,
    seller: { ...settings.seller },
    createdBy: input.actor.id,
  });
  await appendOrgAudit({
    orgId: org.id,
    actorId: input.actor.id,
    actorEmail: input.actor.email,
    action: "invoice.created",
    target: invoice.id,
    details: { number: invoice.number, amountRub, planId: plan.id, period: input.period },
  });
  return invoice;
}

export async function claimCompanyInvoice(orgId: string, invoiceId: string, actor: { id: string; email: string }): Promise<OrganizationInvoice> {
  const [org, invoices] = await Promise.all([getOrganization(orgId), listOrgInvoices(orgId)]);
  const before = invoices.find(item => item.id === invoiceId);
  const invoice = await claimOrgInvoicePayment(orgId, invoiceId, actor.id);
  if (!invoice) throw new BillingError("Счёт не найден, уже оплачен или отменён.", 409, "INVOICE_NOT_CLAIMABLE");
  if (!invoice.paymentClaimedAt) throw new BillingError("Не удалось отметить оплату.", 409, "INVOICE_NOT_CLAIMABLE");
  await appendOrgAudit({
    orgId,
    actorId: actor.id,
    actorEmail: actor.email,
    action: "invoice.claimed",
    target: invoice.id,
    details: { number: invoice.number },
  });
  // Push владельцу: первый раз, когда компания отмечает оплату по счёту.
  if (before && !before.paymentClaimedAt) {
    void notifyCompanyInvoiceClaimed({
      invoiceId: invoice.id,
      orgName: org?.name ?? "Компания",
      invoiceNumber: invoice.number,
      amountRub: invoice.amountRub,
      planName: invoice.planName,
    });
  }
  return invoice;
}

async function notifyOrgOwner(orgId: string, message: string): Promise<void> {
  try {
    const members = await listOrgMembers(orgId);
    const owner = members.find(member => member.role === "owner") ?? members[0];
    if (!owner) return;
    await createNotification({ userId: owner.userId, kind: "message", message });
  } catch (error) {
    console.warn("[organizations] не удалось создать уведомление владельцу компании", error);
  }
}

export type ConfirmPaymentResult = {
  invoice: OrganizationInvoice;
  organization: Organization;
  alreadyPaid: boolean;
};

/** Подтверждение оплаты владельцем платформы: продлевает срок и создаёт акт. */
export async function confirmCompanyInvoicePayment(
  orgId: string,
  invoiceId: string,
  actor: { id: string; email: string },
  input: { paymentReference?: string } = {},
  now = Date.now(),
): Promise<ConfirmPaymentResult> {
  const [org, invoices] = await Promise.all([getOrganization(orgId), listOrgInvoices(orgId)]);
  if (!org) throw new BillingError("Компания не найдена.", 404, "ORG_NOT_FOUND");
  const invoice = invoices.find(item => item.id === invoiceId);
  if (!invoice) throw new BillingError("Счёт не найден.", 404, "INVOICE_NOT_FOUND");
  if (invoice.status === "canceled") throw new BillingError("Отменённый счёт нельзя оплатить.", 409, "INVOICE_CANCELED");
  if (invoice.status === "paid") return { invoice, organization: org, alreadyPaid: true };

  const months = invoice.periodMonths > 0 ? invoice.periodMonths : 1;
  const paidUntil = extendedPaidUntil(org.paidUntil, months, now);
  const updatedOrg = await updateOrganizationBilling(orgId, {
    billingPlanId: invoice.planId || org.billingPlanId,
    billingPeriod: invoice.period || org.billingPeriod,
    billingSeats: invoice.seats || org.billingSeats,
    paidUntil,
  });
  if (!updatedOrg) throw new BillingError("Компания не найдена.", 404, "ORG_NOT_FOUND");
  const paidInvoice = await markOrgInvoicePaid(orgId, invoiceId, {
    confirmedBy: actor.id,
    paymentReference: input.paymentReference?.trim().slice(0, 200) ?? "",
  });
  if (!paidInvoice) throw new BillingError("Не удалось подтвердить оплату.", 409, "INVOICE_NOT_PAID");
  await appendOrgAudit({
    orgId,
    actorId: actor.id,
    actorEmail: actor.email,
    action: "invoice.paid",
    target: invoice.id,
    details: { number: invoice.number, amountRub: invoice.amountRub, actNumber: paidInvoice.actNumber, paidUntil },
  });
  await notifyOrgOwner(orgId, `Оплата по счёту № ${invoice.number} получена. Доступ к NestDev продлён до ${paidUntil.slice(0, 10)}. Акт № ${paidInvoice.actNumber} доступен в разделе «Оплата и тариф».`);
  void notifyCompanyInvoiceConfirmed({
    invoiceId: invoice.id,
    orgName: org.name,
    invoiceNumber: invoice.number,
    amountRub: invoice.amountRub,
    planName: invoice.planName,
    actNumber: paidInvoice.actNumber,
    paidUntil,
  });
  return { invoice: paidInvoice, organization: updatedOrg, alreadyPaid: false };
}

export async function extendCompanyAccess(
  orgId: string,
  days: number,
  actor: { id: string; email: string },
  note = "",
  now = Date.now(),
): Promise<Organization> {
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new BillingError("Срок продления — от 1 до 365 дней.", 400, "BAD_EXTEND_DAYS");
  const org = await getOrganization(orgId);
  if (!org) throw new BillingError("Компания не найдена.", 404, "ORG_NOT_FOUND");
  const current = org.paidUntil ? Date.parse(org.paidUntil) : 0;
  const base = Math.max(now, Number.isFinite(current) ? current : 0);
  const paidUntil = addDaysIso(base, days);
  const updated = await updateOrganizationBilling(orgId, {
    billingPlanId: org.billingPlanId || "manual",
    billingPeriod: org.billingPeriod || "manual",
    billingSeats: org.billingSeats || 5,
    paidUntil,
  });
  if (!updated) throw new BillingError("Компания не найдена.", 404, "ORG_NOT_FOUND");
  await appendOrgAudit({
    orgId,
    actorId: actor.id,
    actorEmail: actor.email,
    action: "billing.extended",
    target: orgId,
    details: { days, paidUntil, note: note.trim().slice(0, 200) },
  });
  await notifyOrgOwner(orgId, `Доступ компании к NestDev продлён до ${paidUntil.slice(0, 10)}.`);
  return updated;
}

export async function setCompanyInvoiceReceipt(
  orgId: string,
  invoiceId: string,
  receiptNumber: string,
  actor: { id: string; email: string },
): Promise<OrganizationInvoice> {
  if (receiptNumber.trim().length < 2) throw new BillingError("Укажите номер чека.", 400, "BAD_RECEIPT_NUMBER");
  const invoice = await setOrgInvoiceReceipt(orgId, invoiceId, receiptNumber);
  if (!invoice) throw new BillingError("Чек можно привязать только к оплаченному счёту.", 409, "INVOICE_NOT_PAID");
  await appendOrgAudit({
    orgId,
    actorId: actor.id,
    actorEmail: actor.email,
    action: "invoice.receipt",
    target: invoice.id,
    details: { number: invoice.number, receiptNumber: invoice.receiptNumber },
  });
  return invoice;
}

export async function startCompanyPilot(
  orgId: string,
  department: string,
  actor: { id: string; email: string },
): Promise<OrganizationPilot> {
  const existing = await getOrgPilot(orgId);
  if (existing) throw new BillingError("Пилот уже запускался для этой компании. Продолжите работу по тарифу.", 409, "PILOT_ALREADY_USED");
  const org = await getOrganization(orgId);
  if (!org) throw new BillingError("Компания не найдена.", 404, "ORG_NOT_FOUND");
  const pilot = await startOrgPilot({ orgId, department: department.trim(), startedBy: actor.id });
  const currentUntil = org.paidUntil ? Date.parse(org.paidUntil) : 0;
  const pilotUntil = Date.parse(pilot.endsAt);
  const paidUntil = Number.isFinite(currentUntil) && currentUntil > pilotUntil ? org.paidUntil : pilot.endsAt;
  await updateOrganizationBilling(orgId, { billingPlanId: "pilot", billingPeriod: "pilot", billingSeats: 5, paidUntil });
  await appendOrgAudit({
    orgId,
    actorId: actor.id,
    actorEmail: actor.email,
    action: "pilot.started",
    target: orgId,
    details: { department: pilot.department, endsAt: pilot.endsAt },
  });
  return pilot;
}

/** Проверка, что владелец/администратор компании имеет право на действие при текущем статусе оплаты. */
export async function companyRestrictedReason(org: Organization): Promise<string | null> {
  const settings = await getCompanyBillingSettings();
  const summary = companyBillingSummary(org, settings);
  if (summary.accessMode === "full") return null;
  if (summary.accessMode === "readonly") {
    return "Оплата компании просрочена. Проекты доступны только для просмотра; продлите оплату в разделе «Оплата и тариф».";
  }
  return "Оплата компании просрочена. Доступ к проектам приостановлен; оплатите счёт в разделе «Оплата и тариф».";
}

export { getCompanyBillingSettings, isSellerReady, sellerMissingFields, type CompanySeller };
