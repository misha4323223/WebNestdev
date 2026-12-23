import { getUser, getUserLastSeenAt } from "../auth/auth-store.js";
import { getProject } from "../project-store.js";
import {
  activePlans,
  DEFAULT_SELLER,
  getCompanyBillingSettings,
  isSellerReady,
  SELLER_SOURCE_NOTE,
  sellerMissingFields,
  type CompanyBillingSettings,
  type CompanyPlanLevel,
  type CompanySeller,
} from "./billing-settings.js";
import { companyBillingSummary } from "./billing-state.js";
import { companyWorkspaceUsage, type CompanyCreditView, type CompanyIncludedLimits, type CompanyStorageView } from "./billing.js";
import {
  getOrgPilot,
  listAllOrganizations,
  listOrgAudit,
  listOrgInvoices,
  listOrgMembers,
  listOrgProjects,
} from "./store.js";

export type OwnerOrganizationView = {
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
  billing: ReturnType<typeof companyBillingSummary>;
  /** Кредиты, лимиты и хранилище компании; `seatLimit: null` — без ограничения мест. */
  usage: { level: CompanyPlanLevel; seatLimit: number | null; included: CompanyIncludedLimits; credits: CompanyCreditView; storage: CompanyStorageView };
  ownerEmail: string | null;
  membersCount: number;
  members: Array<{ userId: string; email: string; role: string }>;
  projectsCount: number;
  projects: Array<{ id: string; name: string; updatedAt: string; ownerId: string }>;
  invoices: Awaited<ReturnType<typeof listOrgInvoices>>;
  pilot: { department: string; startsAt: string; endsAt: string; status: "active" | "finished" } | null;
  activity: {
    lastLoginAt: string | null;
    lastProjectUpdatedAt: string | null;
    lastAuditAt: string | null;
    lastActivityAt: string | null;
  };
};

export type OwnerConsoleData = {
  settings: CompanyBillingSettings;
  sellerReady: boolean;
  sellerMissingFields: string[];
  /** Эталон известных данных продавца из юридических документов. */
  sellerDefaults: CompanySeller;
  sellerSourceNote: string;
  organizations: OwnerOrganizationView[];
  publicPlans: ReturnType<typeof activePlans>;
};

function latest(values: Array<string | null | undefined>): string | null {
  let best: string | null = null;
  let bestTime = 0;
  for (const value of values) {
    if (!value) continue;
    const time = Date.parse(value);
    if (Number.isFinite(time) && time > bestTime) { best = new Date(time).toISOString(); bestTime = time; }
  }
  return best;
}

/**
 * Данные кабинета владельца платформы: все компании, их оплата, счета,
 * участники, проекты и активность. Только чтение; изменения — отдельными
 * действиями в billing.ts.
 */
export async function ownerConsoleData(now = Date.now()): Promise<OwnerConsoleData> {
  const [settings, orgs] = await Promise.all([getCompanyBillingSettings(), listAllOrganizations()]);
  const organizations = await Promise.all(orgs.map(async org => {
    const [membersRaw, links, invoices, audit, pilot] = await Promise.all([
      listOrgMembers(org.id),
      listOrgProjects(org.id),
      listOrgInvoices(org.id),
      listOrgAudit(org.id, 1),
      getOrgPilot(org.id),
    ]);
    const members = await Promise.all(membersRaw.map(async member => {
      const user = await getUser(member.userId).catch(() => null);
      return { userId: member.userId, email: user?.email ?? "", role: member.role };
    }));
    const projects = (await Promise.all(links.map(async link => {
      const project = await getProject(link.projectId);
      return project ? { id: project.id, name: project.name, updatedAt: project.updatedAt, ownerId: project.userId } : null;
    }))).filter((item): item is NonNullable<typeof item> => item !== null);
    const [logins, workspace] = await Promise.all([
      Promise.all(membersRaw.map(member => getUserLastSeenAt(member.userId).catch(() => null))),
      companyWorkspaceUsage(org, settings, new Date(now)),
    ]);
    const lastLoginAt = latest(logins);
    const lastProjectUpdatedAt = latest(projects.map(project => project.updatedAt));
    const lastAuditAt = audit[0]?.at ?? null;
    const billing = companyBillingSummary(org, settings, now);
    return {
      organization: {
        id: org.id, name: org.name, createdBy: org.createdBy, createdAt: org.createdAt, updatedAt: org.updatedAt,
        billingPlanId: org.billingPlanId, billingPeriod: org.billingPeriod, billingSeats: org.billingSeats, paidUntil: org.paidUntil,
      },
      billing,
      usage: { level: workspace.level, seatLimit: billing.seats > 0 ? billing.seats : null, included: workspace.included, credits: workspace.credits, storage: workspace.storage },
      ownerEmail: members.find(member => member.role === "owner")?.email ?? null,
      membersCount: membersRaw.length,
      members,
      projectsCount: projects.length,
      projects,
      invoices,
      pilot: pilot ? {
        department: pilot.department,
        startsAt: pilot.startsAt,
        endsAt: pilot.endsAt,
        status: Date.parse(pilot.endsAt) > now ? "active" as const : "finished" as const,
      } : null,
      activity: {
        lastLoginAt,
        lastProjectUpdatedAt,
        lastAuditAt,
        lastActivityAt: latest([lastLoginAt, lastProjectUpdatedAt, lastAuditAt]),
      },
    };
  }));
  return {
    settings,
    sellerReady: isSellerReady(settings.seller),
    sellerMissingFields: sellerMissingFields(settings.seller),
    sellerDefaults: { ...DEFAULT_SELLER },
    sellerSourceNote: SELLER_SOURCE_NOTE,
    organizations,
    publicPlans: activePlans(settings),
  };
}
