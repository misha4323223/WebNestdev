import { creditBalance, grantCredits } from "../billing/credit-store.js";
import { creditPriceRub, creditSettings, publicCreditTopUp, type PublicCreditTopUp } from "../billing/credit-settings.js";
import { getCompanyBillingSettings, sellerMissingFields } from "./billing-settings.js";
import { BillingError } from "./errors.js";
import { appendOrgAudit, createOrgInvoice } from "./store.js";
import { orgSubjectId } from "./subject.js";
import type { Organization, OrganizationInvoice } from "./types.js";

/** Внутренний id счёта на докупку кредитов: это не тариф, срок доступа компании он не меняет. */
export const CREDIT_INVOICE_PLAN_ID = "credits";
export const CREDIT_INVOICE_PLAN_NAME = "Кредиты NestDev";

export function creditTopUpView(): PublicCreditTopUp {
  return publicCreditTopUp();
}

export function isCreditInvoice(invoice: Pick<OrganizationInvoice, "credits">): boolean {
  return Number(invoice.credits) > 0;
}

export type CreateCompanyCreditInvoiceInput = {
  credits: number;
  legalName: string;
  inn: string;
  kpp: string;
  buyerAddress: string;
  buyerSignatory: string;
  actor: { id: string; email: string };
};

/** Счёт на докупку кредитов компании: ставка и границы берутся из настроек докупки кредитов. */
export async function createCompanyCreditInvoice(
  org: Organization,
  input: CreateCompanyCreditInvoiceInput,
): Promise<OrganizationInvoice> {
  const settings = await getCompanyBillingSettings();
  const missing = sellerMissingFields(settings.seller);
  if (missing.length) {
    throw new BillingError(
      `Счёт пока нельзя выставить: владелец платформы не заполнил реквизиты продавца (${missing.join(", ")}).`,
      409,
      "SELLER_NOT_CONFIGURED",
    );
  }
  const limit = creditSettings();
  const credits = Math.round(Number(input.credits));
  if (!Number.isInteger(credits) || credits < limit.minCredits) {
    throw new BillingError(`Минимальная докупка — ${limit.minCredits.toLocaleString("ru-RU")} кредитов.`, 400, "BAD_CREDITS");
  }
  if (credits > limit.maxCredits) {
    throw new BillingError(`Максимум за одну докупку — ${limit.maxCredits.toLocaleString("ru-RU")} кредитов.`, 400, "BAD_CREDITS");
  }
  const amountRub = creditPriceRub(credits, limit);
  const invoice = await createOrgInvoice({
    orgId: org.id,
    legalName: input.legalName.trim(),
    inn: input.inn.trim(),
    kpp: input.kpp.trim(),
    buyerAddress: input.buyerAddress.trim(),
    buyerSignatory: input.buyerSignatory.trim(),
    amountRub,
    description: `${CREDIT_INVOICE_PLAN_NAME} — ${credits.toLocaleString("ru-RU")} шт.`,
    planId: CREDIT_INVOICE_PLAN_ID,
    planName: CREDIT_INVOICE_PLAN_NAME,
    period: "one_time",
    periodMonths: 1,
    seats: 0,
    credits,
    seller: { ...settings.seller },
    createdBy: input.actor.id,
  });
  await appendOrgAudit({
    orgId: org.id,
    actorId: input.actor.id,
    actorEmail: input.actor.email,
    action: "invoice.created",
    target: invoice.id,
    details: { number: invoice.number, amountRub, credits, planId: CREDIT_INVOICE_PLAN_ID },
  });
  return invoice;
}

/**
 * Зачисляет кредиты по оплаченному счёту. Идентификатор записи привязан к счёту:
 * повторное подтверждение или сбой между зачислением и сменой статуса не удваивают кредиты.
 */
export async function applyCreditInvoicePayment(
  orgId: string,
  invoice: OrganizationInvoice,
  now = new Date(),
): Promise<{ balance: number; credits: number; granted: boolean }> {
  const credits = Math.round(Number(invoice.credits));
  if (!Number.isInteger(credits) || credits <= 0) {
    throw new BillingError("Счёт не содержит кредитов.", 400, "NOT_CREDIT_INVOICE");
  }
  const subject = orgSubjectId(orgId);
  const granted = await grantCredits(subject, credits, "org-purchase:" + invoice.id, now);
  return { balance: await creditBalance(subject), credits, granted };
}
