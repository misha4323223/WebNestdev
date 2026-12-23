import { createNotification } from "../account/notification-store.js";
import { PLAN_CATALOG } from "../account/plans.js";
import { getStorageOverview, type StorageOverview } from "../account/storage-quota.js";
import { getCreditBudget } from "../account/usage-store.js";
import { getUser } from "../auth/auth-store.js";
import { getProject } from "../project-store.js";
import { notifyCompanyInvoiceClaimed, notifyCompanyInvoiceConfirmed } from "../push/events.js";
import type { PublicCreditTopUp } from "../billing/credit-settings.js";
import {
  activePlans,
  getCompanyBillingSettings,
  isSellerReady,
  periodMonths,
  planById,
  priceForPlan,
  sellerMissingFields,
  type CompanyBillingSettings,
  type CompanyPlan,
  type CompanyPlanLevel,
  type CompanySeller,
} from "./billing-settings.js";
import {
  addDaysIso,
  companyBillingSummary,
  companyLimits,
  extendedPaidUntil,
  type CompanyBillingSummary,
} from "./billing-state.js";
import { applyCreditInvoicePayment, creditTopUpView, isCreditInvoice } from "./credit-topup.js";
import { grantOrganizationCredits, organizationCreditUsageSummary } from "./credits.js";
import { BillingError } from "./errors.js";
import { orgSubjectId } from "./subject.js";
import {
  appendOrgAudit,
  claimOrgInvoicePayment,
  createOrgInvoice,
  getOrganization,
  listOrgInvoices,
  listOrgMembers,
  listOrgProjects,
  markOrgInvoicePaid,
  setOrgInvoiceReceipt,
  updateOrganizationBilling,
} from "./store.js";
import type { Organization, OrganizationInvoice } from "./types.js";

export { BillingError } from "./errors.js";

/** Режим доступа к проектам компании для проверок в collaboration/access. */
export async function organizationAccessMode(orgId: string): Promise<"full" | "readonly" | "billing_only"> {
  const [org, settings] = await Promise.all([getOrganization(orgId), getCompanyBillingSettings()]);
  if (!org) return "billing_only";
  return companyBillingSummary(org, settings).accessMode;
}

/** Что входит в тариф компании на её уровне («Плюс», «Премиум» или «Интерпрайз»). */
export type CompanyIncludedLimits = {
  levelName: string;
  storageBytes: number;
  databaseBytes: number;
  functionsPerSite: number;
  imagesPerDay: number | null;
  webSearchesPerDay: number | null;
  customDomains: number;
  /** SSO-вход: возможность тарифа «Интерпрайз» (сам вход подключается отдельно). */
  sso: boolean;
  /** Журнал аудита: входит в «Интерпрайз»; маршрут `/api/organizations/:id/audit` работает на всех уровнях. */
  auditLog: boolean;
  /** Приоритетная поддержка: признак тарифа «Интерпрайз». */
  prioritySupport: boolean;
};

/** Кредиты компании за месяц: пул тарифа, остаток и расход по сотрудникам и проектам. */
export type CompanyCreditView = {
  month: string;
  used: number;
  /** Месячный пул тарифа и надбавки; докупленные и подаренные кредиты сюда не входят. */
  planLimit: number;
  /** Общий лимит: пул тарифа плюс неистраченные дополнительные кредиты. */
  limit: number;
  bonus: number;
  purchased: number;
  remaining: number;
  perMonth: number;
  byMember: Array<{ userId: string; email: string; credits: number }>;
  byProject: Array<{ projectId: string; name: string; credits: number }>;
};

export type CompanyStorageView = {
  usedBytes: number;
  hostingBytes: number;
  mediaBytes: number;
  limitBytes: number;
  state: StorageOverview["state"];
  projects: StorageOverview["projects"];
};

export type CompanyWorkspaceUsage = {
  level: CompanyPlanLevel;
  included: CompanyIncludedLimits;
  credits: CompanyCreditView;
  storage: CompanyStorageView;
};

/** Общий расход компании: кредиты и хранилище по её subject `org:<id>`. */
export async function companyWorkspaceUsage(
  org: Organization,
  settings: CompanyBillingSettings,
  now = new Date(),
): Promise<CompanyWorkspaceUsage> {
  const limits = companyLimits(org, settings);
  const subject = orgSubjectId(org.id);
  const [budget, usage, storage, members, links] = await Promise.all([
    getCreditBudget(subject, limits.level, now),
    organizationCreditUsageSummary(org.id, now),
    getStorageOverview(subject, limits.level).catch(() => ({
      usedBytes: 0, hostingBytes: 0, mediaBytes: 0, limitBytes: PLAN_CATALOG[limits.level].limits.storageBytes,
      state: "ok" as const, measuredAt: null, projects: [],
    })),
    listOrgMembers(org.id),
    listOrgProjects(org.id),
  ]);
  const [memberEmails, projectNames] = await Promise.all([
    Promise.all(members.map(async member => ({
      userId: member.userId,
      email: (await getUser(member.userId).catch(() => null))?.email ?? member.email ?? member.userId,
    }))),
    Promise.all(links.map(async link => {
      const project = await getProject(link.projectId).catch(() => null);
      return { projectId: link.projectId, name: project?.name ?? link.projectId };
    })),
  ]);
  const catalog = PLAN_CATALOG[limits.level].limits;
  const byMember = memberEmails
    .map(member => ({ ...member, credits: usage.byActor.get(member.userId) ?? 0 }))
    .filter(item => item.credits > 0)
    .sort((a, b) => b.credits - a.credits);
  const byProject = projectNames
    .map(project => ({ ...project, credits: usage.byProject.get(project.projectId) ?? 0 }))
    .filter(item => item.credits > 0)
    .sort((a, b) => b.credits - a.credits);
  const enterprise = limits.level === "enterprise";
  return {
    level: limits.level,
    included: {
      levelName: PLAN_CATALOG[limits.level].name,
      storageBytes: catalog.storageBytes,
      databaseBytes: catalog.databaseBytes,
      functionsPerSite: catalog.functionsPerSite,
      imagesPerDay: catalog.imagesPerDay,
      webSearchesPerDay: catalog.webSearchesPerDay,
      customDomains: catalog.customDomains,
      sso: enterprise,
      auditLog: enterprise,
      prioritySupport: enterprise,
    },
    credits: {
      month: budget.month,
      used: budget.used,
      planLimit: budget.planLimit,
      limit: budget.limit,
      bonus: budget.bonus,
      purchased: budget.purchased,
      remaining: budget.remaining,
      perMonth: limits.creditsPerMonth,
      byMember,
      byProject,
    },
    storage: {
      usedBytes: storage.usedBytes,
      hostingBytes: storage.hostingBytes,
      mediaBytes: storage.mediaBytes,
      limitBytes: storage.limitBytes,
      state: storage.state,
      projects: storage.projects,
    },
  };
}

export type CompanyBillingView = CompanyBillingSummary & {
  sellerReady: boolean;
  canCreateInvoice: boolean;
  seatsUsed: number;
  projectsUsed: number;
  included: CompanyIncludedLimits;
  credits: CompanyCreditView;
  storage: CompanyStorageView;
  /** Условия докупки кредитов: цена за 1 000 и допустимые границы. */
  creditTopUp: PublicCreditTopUp;
  plans: Array<Pick<CompanyPlan, "id" | "name" | "description" | "monthlyPriceRub" | "yearlyPriceRub" | "seats" | "projects" | "level" | "creditsPerMonth">>;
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
    level: plan.level,
    creditsPerMonth: plan.creditsPerMonth,
  }));
  const [workspace, members, links] = await Promise.all([
    companyWorkspaceUsage(org, settings),
    listOrgMembers(org.id),
    listOrgProjects(org.id),
  ]);
  return {
    ...summary,
    sellerReady,
    canCreateInvoice: sellerReady && plans.some(plan => plan.monthlyPriceRub > 0),
    seatsUsed: members.length,
    projectsUsed: links.length,
    included: workspace.included,
    credits: workspace.credits,
    storage: workspace.storage,
    creditTopUp: creditTopUpView(),
    plans,
  };
}

/** Начисляет компании дополнительные кредиты (действие владельца платформы). */
export async function grantCompanyCredits(
  orgId: string,
  credits: number,
  note: string,
  actor: { id: string; email: string },
): Promise<{ balance: number; credits: number }> {
  const org = await getOrganization(orgId);
  if (!org) throw new BillingError("Компания не найдена.", 404, "ORG_NOT_FOUND");
  const amount = Math.round(Number(credits));
  if (!Number.isInteger(amount) || amount < 1 || amount > 1_000_000) {
    throw new BillingError("Кредиты — целое число от 1 до 1 000 000.", 400, "BAD_CREDITS");
  }
  const result = await grantOrganizationCredits(orgId, amount, note);
  await appendOrgAudit({
    orgId,
    actorId: actor.id,
    actorEmail: actor.email,
    action: "credits.granted",
    target: orgId,
    details: { credits: result.credits, note: result.note, balance: result.balance },
  });
  return { balance: result.balance, credits: result.credits };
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
  // У тарифа уровня «Интерпрайз» места не ограничены: в счёте 0 и текст без числа мест.
  const seatsUnlimited = plan.level === "enterprise";
  const seatsLabel = seatsUnlimited ? "без ограничения мест" : `${plan.seats} ${plan.seats === 1 ? "место" : "мест"}`;
  const description = `${plan.name}: доступ к NestDev для компании, ${periodLabel}, ${seatsLabel}`;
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
    seats: seatsUnlimited ? 0 : plan.seats,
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

  if (isCreditInvoice(invoice)) {
    // Счёт на докупку кредитов: зачисляем кредиты и создаём акт, но тариф и срок доступа не меняем.
    const applied = await applyCreditInvoicePayment(orgId, invoice, new Date(now));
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
      details: {
        number: invoice.number,
        amountRub: invoice.amountRub,
        actNumber: paidInvoice.actNumber,
        credits: applied.credits,
        balance: applied.balance,
      },
    });
    await notifyOrgOwner(orgId, `Оплата по счёту № ${invoice.number} получена. Кредиты компании начислены: +${applied.credits.toLocaleString("ru-RU")}. Акт № ${paidInvoice.actNumber} доступен в разделе «Оплата и тариф».`);
    void notifyCompanyInvoiceConfirmed({
      invoiceId: invoice.id,
      orgName: org.name,
      invoiceNumber: invoice.number,
      amountRub: invoice.amountRub,
      planName: invoice.planName,
      actNumber: paidInvoice.actNumber,
    });
    return { invoice: paidInvoice, organization: org, alreadyPaid: false };
  }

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
