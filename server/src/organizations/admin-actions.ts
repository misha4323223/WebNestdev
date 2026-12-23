import { z } from "zod";
import { PLAN_CATALOG } from "../account/plans.js";
import { recordAudit } from "../security/audit-journal.js";
import {
  confirmCompanyInvoicePayment,
  extendCompanyAccess,
  grantCompanyCredits,
  setCompanyInvoiceReceipt,
  type ConfirmPaymentResult,
} from "./billing.js";
import {
  saveCompanyBillingSettings,
  type CompanyBillingSettings,
} from "./billing-settings.js";
import type { Organization, OrganizationInvoice } from "./types.js";

/**
 * Общие схемы и действия кабинета владельца: одинаково работают из веб-кабинета
 * (`/api/platform/company-billing/*`, вход по cookie) и из удалённой админки
 * (`/api/admin/company-billing/*`, вход по Bearer-токену).
 */

export type BillingActor = { id: string; email: string };
export type BillingActorType = "user" | "admin";

const optionalDigits = (pattern: RegExp, message: string) =>
  z.string().trim().regex(pattern, message).or(z.literal(""));

export const companySellerSchema = z.object({
  fullName: z.string().trim().max(160),
  inn: optionalDigits(/^\d{10}(\d{2})?$/, "ИНН — 10 или 12 цифр"),
  statusText: z.string().trim().max(160),
  address: z.string().trim().max(300),
  bankName: z.string().trim().max(200),
  bik: optionalDigits(/^\d{9}$/, "БИК — 9 цифр"),
  correspondentAccount: optionalDigits(/^\d{20}$/, "Корр. счёт — 20 цифр"),
  settlementAccount: optionalDigits(/^\d{20}$/, "Расчётный счёт — 20 цифр"),
  email: z.string().trim().email("Проверьте email").max(200).or(z.literal("")),
  phone: z.string().trim().max(40),
  vatNote: z.string().trim().max(300),
});

export const companyPlanSchema = z.object({
  id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{1,31}$/, "ID тарифа: латиница, цифры, дефис").refine(id => id !== "pilot" && id !== "manual", "ID pilot и manual заняты"),
  name: z.string().trim().min(1, "Укажите название тарифа").max(80),
  description: z.string().trim().max(300).optional().default(""),
  monthlyPriceRub: z.number().int().min(0).max(10_000_000),
  yearlyPriceRub: z.number().int().min(0).max(100_000_000),
  seats: z.number().int().min(1).max(500),
  projects: z.number().int().min(0).max(1000),
  /** Уровень лимитов платформы: «Плюс» (pro), «Премиум» (team) или «Интерпрайз» (enterprise). */
  level: z.enum(["pro", "team", "enterprise"]).optional(),
  /** Месячный пул кредитов компании; пусто — по уровню тарифа (8 000 / 16 000 / 32 000). */
  creditsPerMonth: z.number().int().min(0).max(10_000_000).optional(),
  active: z.boolean().optional().default(true),
});

export const companyBillingSettingsSchema = z.object({
  seller: companySellerSchema.optional(),
  plans: z.array(companyPlanSchema).max(20).optional(),
  graceDays: z.number().int().min(0).max(30).optional(),
}).refine(body => Boolean(body.seller || body.plans || body.graceDays !== undefined), { message: "Пустые настройки" });

export const companyInvoiceParamsSchema = z.object({
  orgId: z.string().min(1),
  invoiceId: z.string().min(1),
});
export const companyOrgParamsSchema = z.object({ orgId: z.string().min(1) });
export const companyInvoiceConfirmSchema = z.object({ paymentReference: z.string().trim().max(200).optional() });
export const companyInvoiceReceiptSchema = z.object({ receiptNumber: z.string().trim().min(2).max(100) });
export const companyOrgExtendSchema = z.object({ days: z.number().int().min(1).max(365), note: z.string().trim().max(200).optional() });
export const companyCreditsGrantSchema = z.object({
  credits: z.number().int().min(1).max(1_000_000),
  note: z.string().trim().max(200).optional(),
});

export async function saveCompanySettingsAction(
  input: z.infer<typeof companyBillingSettingsSchema>,
  actor: BillingActor,
  actorType: BillingActorType,
  ip?: string,
): Promise<CompanyBillingSettings> {
  const saved = await saveCompanyBillingSettings(input);
  await recordAudit({
    action: "company.billing.settings.updated",
    actorType,
    actorId: actor.id,
    actorLabel: actor.email,
    ip,
    details: {
      sellerReady: Boolean(saved.seller.bankName && saved.seller.settlementAccount && saved.seller.bik && saved.seller.correspondentAccount),
      plans: saved.plans.map(plan => `${plan.name}: ${plan.monthlyPriceRub} ₽/мес, ${plan.level === "enterprise" ? "без ограничения мест" : `${plan.seats} мест`}, уровень «${PLAN_CATALOG[plan.level].name}», ${plan.creditsPerMonth} кредитов`),
      graceDays: saved.graceDays,
    },
  });
  return saved;
}

export async function confirmCompanyInvoiceAction(
  orgId: string,
  invoiceId: string,
  input: z.infer<typeof companyInvoiceConfirmSchema>,
  actor: BillingActor,
  actorType: BillingActorType,
  ip?: string,
): Promise<ConfirmPaymentResult> {
  const result = await confirmCompanyInvoicePayment(orgId, invoiceId, actor, { paymentReference: input.paymentReference });
  await recordAudit({
    action: "company.invoice.paid",
    actorType,
    actorId: actor.id,
    actorLabel: actor.email,
    target: orgId,
    ip,
    details: { invoiceId, number: result.invoice.number, amountRub: result.invoice.amountRub, paidUntil: result.organization.paidUntil },
  });
  return result;
}

export async function setCompanyReceiptAction(
  orgId: string,
  invoiceId: string,
  input: z.infer<typeof companyInvoiceReceiptSchema>,
  actor: BillingActor,
  actorType: BillingActorType,
  ip?: string,
): Promise<OrganizationInvoice> {
  const invoice = await setCompanyInvoiceReceipt(orgId, invoiceId, input.receiptNumber, actor);
  await recordAudit({
    action: "company.invoice.receipt",
    actorType,
    actorId: actor.id,
    actorLabel: actor.email,
    target: orgId,
    ip,
    details: { invoiceId, number: invoice.number, receiptNumber: invoice.receiptNumber },
  });
  return invoice;
}

export async function grantCompanyCreditsAction(
  orgId: string,
  input: z.infer<typeof companyCreditsGrantSchema>,
  actor: BillingActor,
  actorType: BillingActorType,
  ip?: string,
): Promise<{ balance: number; credits: number }> {
  const result = await grantCompanyCredits(orgId, input.credits, input.note ?? "", actor);
  await recordAudit({
    action: "company.credits.granted",
    actorType,
    actorId: actor.id,
    actorLabel: actor.email,
    target: orgId,
    ip,
    details: { credits: result.credits, note: input.note ?? "", balance: result.balance },
  });
  return result;
}

export async function extendCompanyAccessAction(
  orgId: string,
  input: z.infer<typeof companyOrgExtendSchema>,
  actor: BillingActor,
  actorType: BillingActorType,
  ip?: string,
): Promise<Organization> {
  const org = await extendCompanyAccess(orgId, input.days, actor, input.note ?? "");
  await recordAudit({
    action: "company.access.extended",
    actorType,
    actorId: actor.id,
    actorLabel: actor.email,
    target: orgId,
    ip,
    details: { days: input.days, paidUntil: org.paidUntil },
  });
  return org;
}
