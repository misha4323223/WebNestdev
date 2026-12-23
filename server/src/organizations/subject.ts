import { getCompanyBillingSettings, type CompanyPlanLevel } from "./billing-settings.js";
import { companyLimits, type CompanyLimits } from "./billing-state.js";
import { getOrganization, getOrganizationProject } from "./store.js";
import type { Organization } from "./types.js";

/**
 * Биллинговый субъект компании.
 *
 * Проекты компании принадлежат ей, а не создателю: кредиты, хранилище, сайты,
 * клиентская база и расход модели считаются на синтетический subject `org:<id>`.
 * Для этого не пришлось переписывать таблицы: `user_id` в них уже строка, и
 * `org:<id>` просто занимает её место. Личные проекты работают как раньше — их
 * subject совпадает с id владельца.
 */
export const ORG_SUBJECT_PREFIX = "org:";

export function orgSubjectId(orgId: string): string {
  return ORG_SUBJECT_PREFIX + orgId;
}

export function isOrganizationSubject(id: string | null | undefined): boolean {
  return Boolean(id && id.startsWith(ORG_SUBJECT_PREFIX));
}

export function organizationIdFromSubject(id: string): string | null {
  return isOrganizationSubject(id) ? id.slice(ORG_SUBJECT_PREFIX.length) : null;
}

/** Организация и её лимиты по subject или id организации; `null` — компании нет. */
export async function organizationBillingInfo(orgIdOrSubject: string): Promise<{ org: Organization; limits: CompanyLimits; settings: Awaited<ReturnType<typeof getCompanyBillingSettings>> } | null> {
  const orgId = organizationIdFromSubject(orgIdOrSubject) ?? orgIdOrSubject;
  if (!orgId) return null;
  const org = await getOrganization(orgId).catch(() => null);
  if (!org) return null;
  const settings = await getCompanyBillingSettings();
  return { org, limits: companyLimits(org, settings), settings };
}

/** Уровень тарифа компании («Плюс» или «Премиум»); `null` — организации нет. */
export async function organizationPlanLevel(orgIdOrSubject: string): Promise<CompanyPlanLevel | null> {
  const info = await organizationBillingInfo(orgIdOrSubject);
  return info ? info.limits.level : null;
}

/** Месячный пул кредитов компании; `null` — организации нет. */
export async function organizationCreditPool(orgIdOrSubject: string): Promise<number | null> {
  const info = await organizationBillingInfo(orgIdOrSubject);
  return info ? info.limits.creditsPerMonth : null;
}

export type BillingSubject = {
  /** `org:<id>` для проекта компании, id владельца — для личного проекта. */
  subject: string;
  organizationId: string | null;
  organizationName: string | null;
  /** Уровень тарифа компании; `null` — проект личный. */
  level: CompanyPlanLevel | null;
};

/**
 * Биллинговый субъект проекта: компания, если проект привязан к ней, иначе
 * технический владелец `project.userId`. Технический владелец остаётся нужен
 * песочнице, секретам и архиву — они привязаны к id создателя.
 */
export async function projectBillingSubject(project: { id: string; userId: string }): Promise<BillingSubject> {
  const link = await getOrganizationProject(project.id).catch(() => null);
  if (!link) {
    return { subject: project.userId, organizationId: null, organizationName: null, level: null };
  }
  const [org, settings] = await Promise.all([
    getOrganization(link.orgId).catch(() => null),
    getCompanyBillingSettings(),
  ]);
  return {
    subject: orgSubjectId(link.orgId),
    organizationId: link.orgId,
    organizationName: org?.name ?? null,
    level: org ? companyLimits(org, settings).level : "pro",
  };
}
