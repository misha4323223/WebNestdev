import { apiJson, apiUrl } from "./api";

export type OrgRole = "owner" | "admin" | "member";

export type OrganizationSummary = {
  id: string;
  name: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  billingPlanId: string;
  billingPeriod: string;
  billingSeats: number;
  paidUntil: string | null;
  role: OrgRole;
  membersCount: number;
  projectsCount: number;
};

export type OrgMember = {
  orgId: string;
  userId: string;
  email: string;
  role: OrgRole;
  addedAt: string;
  addedBy: string;
};

export type OrgProject = {
  projectId: string;
  name: string;
  updatedAt: string;
  ownerId: string;
  ownerEmail: string | null;
  canDetach: boolean;
  attachedAt: string;
};

export type OrgSeller = {
  fullName: string;
  inn: string;
  statusText: string;
  address: string;
  bankName: string;
  bik: string;
  correspondentAccount: string;
  settlementAccount: string;
  email: string;
  phone: string;
  vatNote: string;
};

export type OrgPlanLevel = "pro" | "team" | "enterprise";

export type OrgPlan = {
  id: string;
  name: string;
  description: string;
  monthlyPriceRub: number;
  yearlyPriceRub: number;
  seats: number;
  projects: number;
  /** Уровень лимитов платформы: «Плюс» (pro), «Премиум» (team) или «Интерпрайз» (enterprise). */
  level: OrgPlanLevel;
  /** Месячный пул кредитов компании. */
  creditsPerMonth: number;
  active: boolean;
};

export type OrgInvoice = {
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
  /** Количество кредитов в счёте на докупку; 0 — обычный счёт за тариф. */
  credits: number;
  seller: OrgSeller;
  status: "issued" | "paid" | "canceled";
  createdBy: string;
  createdAt: string;
  issuedAt: string;
  paidAt: string | null;
  actNumber: string;
  actDate: string | null;
  paymentClaimedAt: string | null;
  paymentClaimedBy: string;
  paidConfirmedBy: string;
  paymentReference: string;
  receiptNumber: string;
  receiptIssuedAt: string | null;
};

export type OrgAuditEntry = {
  id: string;
  orgId: string;
  at: string;
  actorId: string;
  actorEmail: string;
  action: string;
  target: string;
  details: Record<string, unknown>;
};

export type OrgPilot = {
  orgId: string;
  department: string;
  startsAt: string;
  endsAt: string;
  startedBy: string;
  status: "active" | "finished";
};

export type CompanyBillingStatus = "pilot" | "active" | "expiring" | "grace" | "overdue" | "blocked" | "unpaid";
export type CompanyAccessMode = "full" | "readonly" | "billing_only";

export type CompanyIncludedLimits = {
  levelName: string;
  storageBytes: number;
  databaseBytes: number;
  functionsPerSite: number;
  imagesPerDay: number | null;
  webSearchesPerDay: number | null;
  customDomains: number;
  /** SSO-вход — возможность тарифа «Интерпрайз». */
  sso: boolean;
  /** Журнал аудита — входит в «Интерпрайз». */
  auditLog: boolean;
  /** Приоритетная поддержка — признак тарифа «Интерпрайз». */
  prioritySupport: boolean;
};

export type CompanyCreditView = {
  month: string;
  used: number;
  planLimit: number;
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
  state: "ok" | "warning" | "full";
  projects: Array<{ id: string; name: string; sizeBytes: number; measuredAt: string | null }>;
};

export type CompanyBilling = {
  status: CompanyBillingStatus;
  accessMode: CompanyAccessMode;
  planId: string;
  planName: string;
  period: string;
  /** Места по тарифу; 0 — без ограничения мест (уровень «Интерпрайз»). */
  seats: number;
  projectsLimit: number;
  paidUntil: string | null;
  graceUntil: string | null;
  readonlyUntil: string | null;
  daysLeft: number | null;
  graceDays: number;
  sellerReady: boolean;
  canCreateInvoice: boolean;
  /** Уровень лимитов тарифа компании. */
  level: OrgPlanLevel;
  creditsPerMonth: number;
  seatsUsed: number;
  projectsUsed: number;
  included: CompanyIncludedLimits;
  credits: CompanyCreditView;
  storage: CompanyStorageView;
  /** Настройки докупки кредитов; старый API может их не прислать — интерфейс берёт запасные. */
  creditTopUp?: {
    pricePer1000Rub: number;
    pricePer1000Label: string;
    minCredits: number;
    maxCredits: number;
    minAmountRub: number;
    maxAmountRub: number;
    currency: string;
  };
  plans: OrgPlan[];
};

export type OrganizationDetail = {
  organization: {
    id: string;
    name: string;
    createdBy: string;
    createdAt: string;
    updatedAt: string;
    billingPlanId: string;
    billingPeriod: string;
    billingSeats: number;
    paidUntil: string | null;
  };
  me: string;
  role: OrgRole;
  canManage: boolean;
  canBill: boolean;
  members: OrgMember[];
  projects: OrgProject[];
  invoices: OrgInvoice[];
  audit: OrgAuditEntry[];
  billing: CompanyBilling | null;
  pilot: OrgPilot | null;
};

export type OwnerOrganization = {
  organization: {
    id: string;
    name: string;
    createdBy: string;
    createdAt: string;
    updatedAt: string;
    billingPlanId: string;
    billingPeriod: string;
    billingSeats: number;
    paidUntil: string | null;
  };
  billing: Omit<CompanyBilling, "sellerReady" | "canCreateInvoice" | "plans" | "seatsUsed" | "projectsUsed" | "included" | "credits" | "storage" | "creditTopUp">;
  /** Кредиты, лимиты и хранилище компании; `seatLimit: null` — без ограничения мест. */
  usage: { level: OrgPlanLevel; seatLimit: number | null; included: CompanyIncludedLimits; credits: CompanyCreditView; storage: CompanyStorageView };
  ownerEmail: string | null;
  membersCount: number;
  members: Array<{ userId: string; email: string; role: string }>;
  projectsCount: number;
  projects: Array<{ id: string; name: string; updatedAt: string; ownerId: string }>;
  invoices: OrgInvoice[];
  pilot: { department: string; startsAt: string; endsAt: string; status: "active" | "finished" } | null;
  activity: {
    lastLoginAt: string | null;
    lastProjectUpdatedAt: string | null;
    lastAuditAt: string | null;
    lastActivityAt: string | null;
  };
};

export type OwnerConsoleData = {
  settings: { seller: OrgSeller; plans: OrgPlan[]; graceDays: number; updatedAt: string };
  sellerReady: boolean;
  sellerMissingFields: string[];
  sellerDefaults: OrgSeller;
  sellerSourceNote: string;
  organizations: OwnerOrganization[];
  publicPlans: OrgPlan[];
};

export type PlatformBillingResponse =
  | ({ admin: true } & OwnerConsoleData)
  | { admin: false; adminsConfigured: boolean; guide: string };

export type OwnerConsolePayload = { admin: true } & OwnerConsoleData & { saved?: boolean; alreadyPaid?: boolean; balance?: number; credits?: number };

const jsonHeaders = { "content-type": "application/json" };

export const listOrganizations = () => apiJson<{ organizations: OrganizationSummary[] }>("/api/organizations");
export const createOrganization = (name: string) =>
  apiJson<{ organization: OrganizationSummary }>("/api/organizations", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ name }) });
export const getOrganizationDetail = (orgId: string) => apiJson<OrganizationDetail>(`/api/organizations/${encodeURIComponent(orgId)}`);
export const renameOrganization = (orgId: string, name: string) =>
  apiJson<{ organization: OrganizationDetail["organization"] }>(`/api/organizations/${encodeURIComponent(orgId)}`, { method: "PATCH", headers: jsonHeaders, body: JSON.stringify({ name }) });
export const addOrganizationMember = (orgId: string, email: string, role: "admin" | "member") =>
  apiJson<OrganizationDetail>(`/api/organizations/${encodeURIComponent(orgId)}/members`, { method: "POST", headers: jsonHeaders, body: JSON.stringify({ email, role }) });
export const changeOrganizationMemberRole = (orgId: string, userId: string, role: "admin" | "member") =>
  apiJson<OrganizationDetail>(`/api/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`, { method: "PATCH", headers: jsonHeaders, body: JSON.stringify({ role }) });
export const removeOrganizationMember = (orgId: string, userId: string) =>
  apiJson<OrganizationDetail | { ok: boolean; left: boolean }>(`/api/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`, { method: "DELETE" });
export const attachOrganizationProject = (orgId: string, projectId: string) =>
  apiJson<OrganizationDetail>(`/api/organizations/${encodeURIComponent(orgId)}/projects`, { method: "POST", headers: jsonHeaders, body: JSON.stringify({ projectId }) });
export const detachOrganizationProject = (orgId: string, projectId: string) =>
  apiJson<OrganizationDetail>(`/api/organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" });

export type CreateOrgInvoiceInput = {
  planId: string;
  period: "month" | "year";
  legalName: string;
  inn: string;
  kpp: string;
  buyerAddress: string;
  buyerSignatory: string;
};

export const createOrganizationInvoice = (orgId: string, input: CreateOrgInvoiceInput) =>
  apiJson<{ invoice: OrgInvoice }>(`/api/organizations/${encodeURIComponent(orgId)}/invoices`, { method: "POST", headers: jsonHeaders, body: JSON.stringify(input) });

export type CreateOrgCreditInvoiceInput = {
  credits: number;
  legalName: string;
  inn: string;
  kpp: string;
  buyerAddress: string;
  buyerSignatory: string;
};

export const createOrganizationCreditInvoice = (orgId: string, input: CreateOrgCreditInvoiceInput) =>
  apiJson<{ invoice: OrgInvoice }>(`/api/organizations/${encodeURIComponent(orgId)}/credits/invoice`, { method: "POST", headers: jsonHeaders, body: JSON.stringify(input) });
export const claimOrganizationInvoice = (orgId: string, invoiceId: string) =>
  apiJson<{ invoice: OrgInvoice }>(`/api/organizations/${encodeURIComponent(orgId)}/invoices/${encodeURIComponent(invoiceId)}/claim`, { method: "POST" });
export const cancelOrganizationInvoice = (orgId: string, invoiceId: string) =>
  apiJson<{ invoice: OrgInvoice }>(`/api/organizations/${encodeURIComponent(orgId)}/invoices/${encodeURIComponent(invoiceId)}/cancel`, { method: "POST" });
/** Скачивание всего журнала компании в CSV: сервер отдаёт файл, ошибку читаем как JSON. */
export async function exportOrganizationAudit(orgId: string, locale: string): Promise<{ blob: Blob; filename: string }> {
  const lang = locale === "en" ? "en" : "ru";
  let response: Response;
  try {
    response = await fetch(apiUrl(`/api/organizations/${encodeURIComponent(orgId)}/audit/export?locale=${lang}`), { credentials: "include" });
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error));
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(data?.error ?? ("HTTP " + response.status));
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  return { blob: await response.blob(), filename: match?.[1] ?? `company-audit-${orgId}.csv` };
}

export const getPlatformCompanyBilling = () => apiJson<PlatformBillingResponse>("/api/platform/company-billing");
export const savePlatformCompanyBillingSettings = (input: { seller?: Partial<OrgSeller>; plans?: OrgPlan[]; graceDays?: number }) =>
  apiJson<OwnerConsolePayload>("/api/platform/company-billing/settings", { method: "PUT", headers: jsonHeaders, body: JSON.stringify(input) });
export const confirmPlatformInvoice = (orgId: string, invoiceId: string, paymentReference: string) =>
  apiJson<OwnerConsolePayload>(`/api/platform/company-billing/organizations/${encodeURIComponent(orgId)}/invoices/${encodeURIComponent(invoiceId)}/confirm`, {
    method: "POST", headers: jsonHeaders, body: JSON.stringify({ paymentReference }),
  });
export const setPlatformInvoiceReceipt = (orgId: string, invoiceId: string, receiptNumber: string) =>
  apiJson<OwnerConsolePayload>(`/api/platform/company-billing/organizations/${encodeURIComponent(orgId)}/invoices/${encodeURIComponent(invoiceId)}/receipt`, {
    method: "POST", headers: jsonHeaders, body: JSON.stringify({ receiptNumber }),
  });
export const extendPlatformOrganization = (orgId: string, days: number, note: string) =>
  apiJson<OwnerConsolePayload>(`/api/platform/company-billing/organizations/${encodeURIComponent(orgId)}/extend`, {
    method: "POST", headers: jsonHeaders, body: JSON.stringify({ days, note }),
  });
/** Начисляет компании кредиты сверх месячного пула тарифа. */
export const grantPlatformOrganizationCredits = (orgId: string, credits: number, note: string) =>
  apiJson<OwnerConsolePayload>(`/api/platform/company-billing/organizations/${encodeURIComponent(orgId)}/credits`, {
    method: "POST", headers: jsonHeaders, body: JSON.stringify({ credits, note }),
  });
