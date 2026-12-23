import type { CompanySeller } from "./billing-settings.js";

export type OrgRole = "owner" | "admin" | "member";

export type Organization = {
  id: string;
  name: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** Тариф компании: `pilot`, `manual` или идентификатор из настроек тарифов. */
  billingPlanId: string;
  billingPeriod: string;
  billingSeats: number;
  /** Срок, до которого доступ компании оплачен (или идёт пробный период). */
  paidUntil: string | null;
};

export type OrganizationMember = {
  orgId: string;
  userId: string;
  email: string;
  role: OrgRole;
  addedAt: string;
  addedBy: string;
};

export type OrganizationProject = {
  orgId: string;
  projectId: string;
  addedAt: string;
  addedBy: string;
};

export type InvoiceStatus = "issued" | "paid" | "canceled";

export type OrganizationInvoice = {
  id: string;
  orgId: string;
  number: string;
  legalName: string;
  inn: string;
  kpp: string;
  buyerAddress: string;
  buyerSignatory: string;
  amountRub: number;
  description: string;
  planId: string;
  planName: string;
  period: string;
  periodMonths: number;
  seats: number;
  /** Сколько кредитов начисляется после оплаты; 0 — обычный счёт за тариф. */
  credits: number;
  /** Снимок реквизитов продавца на момент выставления счёта. */
  seller: CompanySeller;
  status: InvoiceStatus;
  createdBy: string;
  createdAt: string;
  issuedAt: string;
  paidAt: string | null;
  actNumber: string;
  actDate: string | null;
  /** Компания нажала «Я оплатил»: ждём проверки поступления денег. */
  paymentClaimedAt: string | null;
  paymentClaimedBy: string;
  paidConfirmedBy: string;
  paymentReference: string;
  receiptNumber: string;
  receiptIssuedAt: string | null;
};

export type OrganizationAuditEntry = {
  id: string;
  orgId: string;
  at: string;
  actorId: string;
  actorEmail: string;
  action: string;
  target: string;
  details: Record<string, unknown>;
};

export type OrganizationPilot = {
  orgId: string;
  department: string;
  startsAt: string;
  endsAt: string;
  startedBy: string;
};
