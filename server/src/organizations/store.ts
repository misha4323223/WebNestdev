import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { getTable, isPostgresEnabled, ydbQuery } from "../storage/pg.js";
import { DEFAULT_SELLER, type CompanySeller } from "./billing-settings.js";
import type {
  OrgRole,
  Organization,
  OrganizationAuditEntry,
  OrganizationInvoice,
  OrganizationMember,
  OrganizationPilot,
  OrganizationProject,
} from "./types.js";

/**
 * Хранилище организаций этапа 2. Работает в двух режимах, как и остальные
 * модули: PostgreSQL в продакшене и JSON-файл в локальной разработке/тестах.
 * Модуль не импортирует project-store и collaboration — обратная зависимость
 * подключается только в access-core, чтобы не было циклов.
 */

const ORG_FILE = "organizations.json";

type OrgData = {
  organizations: Organization[];
  members: OrganizationMember[];
  projects: OrganizationProject[];
  invoices: OrganizationInvoice[];
  audit: OrganizationAuditEntry[];
  pilots: OrganizationPilot[];
};

const EMPTY: OrgData = { organizations: [], members: [], projects: [], invoices: [], audit: [], pilots: [] };

function dataFile(): string {
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), ORG_FILE);
}

async function readData(): Promise<OrgData> {
  try {
    const parsed = JSON.parse(await readFile(dataFile(), "utf8")) as Partial<OrgData> | null;
    return {
      organizations: Array.isArray(parsed?.organizations) ? parsed.organizations.map(normalizeOrganization) : [],
      members: Array.isArray(parsed?.members) ? parsed.members : [],
      projects: Array.isArray(parsed?.projects) ? parsed.projects : [],
      invoices: Array.isArray(parsed?.invoices) ? parsed.invoices.map(normalizeInvoice) : [],
      audit: Array.isArray(parsed?.audit) ? parsed.audit : [],
      pilots: Array.isArray(parsed?.pilots) ? parsed.pilots : [],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { ...EMPTY };
    console.warn("[organizations] не удалось прочитать файл хранилища", error);
    return { ...EMPTY };
  }
}

async function writeData(data: OrgData): Promise<void> {
  const file = dataFile();
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(temp, file);
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
  }
  return new Date(0).toISOString();
}

function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  return iso(value);
}

type OrgRow = {
  id: string; name: string; created_by: string; created_at: unknown; updated_at: unknown;
  billing_plan_id?: string; billing_period?: string; billing_seats?: number | string; paid_until?: unknown;
};
type MemberRow = { org_id: string; user_id: string; role: string; added_at: unknown; added_by: string };
type ProjectRow = { org_id: string; project_id: string; added_at: unknown; added_by: string };
type InvoiceRow = {
  id: string; org_id: string; number: string; legal_name: string; inn: string; kpp: string;
  amount_rub: number | string; description: string; status: string; created_by: string;
  created_at: unknown; issued_at: unknown; paid_at: unknown; act_number: string; act_date: unknown;
  plan_id?: string; plan_name?: string; period?: string; period_months?: number | string; seats?: number | string;
  credits?: number | string;
  buyer_address?: string; buyer_signatory?: string; seller_json?: string; payment_claimed_at?: unknown;
  payment_claimed_by?: string; paid_confirmed_by?: string; payment_reference?: string;
  receipt_number?: string; receipt_issued_at?: unknown;
};

const TRIAL_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Старые организации без billing-полей получают 14-дневный пробный срок от даты создания. */
function normalizeOrganization(org: Organization): Organization {
  if (org.billingPlanId) {
    return { ...org, billingSeats: Number(org.billingSeats) || 0, paidUntil: org.paidUntil ?? null };
  }
  const created = Date.parse(org.createdAt);
  const base = Number.isFinite(created) ? created : Date.now();
  return {
    ...org,
    billingPlanId: "pilot",
    billingPeriod: "pilot",
    billingSeats: 5,
    paidUntil: new Date(base + TRIAL_DAYS * DAY_MS).toISOString(),
  };
}

function parseSellerJson(raw: string | undefined): CompanySeller {
  if (!raw) return { ...DEFAULT_SELLER };
  try {
    const parsed = JSON.parse(raw) as Partial<CompanySeller>;
    return { ...DEFAULT_SELLER, ...parsed };
  } catch {
    return { ...DEFAULT_SELLER };
  }
}

/** Старые счета (до оплаты компаний) получают пустые новые поля и известные реквизиты продавца. */
function normalizeInvoice(invoice: OrganizationInvoice): OrganizationInvoice {
  return {
    ...invoice,
    buyerAddress: invoice.buyerAddress ?? "",
    buyerSignatory: invoice.buyerSignatory ?? "",
    planId: invoice.planId ?? "",
    planName: invoice.planName ?? "",
    period: invoice.period ?? "month",
    periodMonths: Number(invoice.periodMonths) || 1,
    seats: Number(invoice.seats) || 0,
    credits: Number(invoice.credits) || 0,
    seller: invoice.seller && typeof invoice.seller === "object" ? { ...DEFAULT_SELLER, ...invoice.seller } : { ...DEFAULT_SELLER },
    paymentClaimedAt: invoice.paymentClaimedAt ?? null,
    paymentClaimedBy: invoice.paymentClaimedBy ?? "",
    paidConfirmedBy: invoice.paidConfirmedBy ?? "",
    paymentReference: invoice.paymentReference ?? "",
    receiptNumber: invoice.receiptNumber ?? "",
    receiptIssuedAt: invoice.receiptIssuedAt ?? null,
  };
}
type AuditRow = {
  id: string; org_id: string; at: unknown; actor_id: string; actor_email: string;
  action: string; target: string; details_json: string;
};
type PilotRow = { org_id: string; department: string; starts_at: unknown; ends_at: unknown; started_by: string };

function orgRole(value: string): OrgRole {
  return value === "owner" || value === "admin" ? value : "member";
}

function orgFromRow(row: OrgRow): Organization {
  return normalizeOrganization({
    id: row.id, name: row.name, createdBy: row.created_by, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
    billingPlanId: row.billing_plan_id ?? "",
    billingPeriod: row.billing_period ?? "",
    billingSeats: Number(row.billing_seats ?? 0) || 0,
    paidUntil: isoOrNull(row.paid_until),
  });
}
function memberFromRow(row: MemberRow): OrganizationMember {
  return { orgId: row.org_id, userId: row.user_id, email: "", role: orgRole(row.role), addedAt: iso(row.added_at), addedBy: row.added_by };
}
function projectFromRow(row: ProjectRow): OrganizationProject {
  return { orgId: row.org_id, projectId: row.project_id, addedAt: iso(row.added_at), addedBy: row.added_by };
}
function invoiceFromRow(row: InvoiceRow): OrganizationInvoice {
  return normalizeInvoice({
    id: row.id, orgId: row.org_id, number: row.number, legalName: row.legal_name, inn: row.inn, kpp: row.kpp ?? "",
    buyerAddress: row.buyer_address ?? "", buyerSignatory: row.buyer_signatory ?? "",
    amountRub: Number(row.amount_rub), description: row.description ?? "",
    planId: row.plan_id ?? "", planName: row.plan_name ?? "", period: row.period ?? "month",
    periodMonths: Number(row.period_months ?? 1) || 1, seats: Number(row.seats ?? 0) || 0,
    credits: Number(row.credits ?? 0) || 0,
    seller: parseSellerJson(row.seller_json),
    status: row.status === "paid" || row.status === "canceled" ? row.status : "issued",
    createdBy: row.created_by, createdAt: iso(row.created_at), issuedAt: iso(row.issued_at),
    paidAt: isoOrNull(row.paid_at), actNumber: row.act_number ?? "", actDate: isoOrNull(row.act_date),
    paymentClaimedAt: isoOrNull(row.payment_claimed_at), paymentClaimedBy: row.payment_claimed_by ?? "",
    paidConfirmedBy: row.paid_confirmed_by ?? "", paymentReference: row.payment_reference ?? "",
    receiptNumber: row.receipt_number ?? "", receiptIssuedAt: isoOrNull(row.receipt_issued_at),
  });
}
function auditFromRow(row: AuditRow): OrganizationAuditEntry {
  let details: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.details_json || "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) details = parsed as Record<string, unknown>;
  } catch {}
  return {
    id: row.id, orgId: row.org_id, at: iso(row.at), actorId: row.actor_id, actorEmail: row.actor_email,
    action: row.action, target: row.target ?? "", details,
  };
}
function pilotFromRow(row: PilotRow): OrganizationPilot {
  return { orgId: row.org_id, department: row.department, startsAt: iso(row.starts_at), endsAt: iso(row.ends_at), startedBy: row.started_by };
}

// ─── Организации ──────────────────────────────────────────────────────────────

export async function listOrganizationsForUser(userId: string): Promise<Organization[]> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<OrgRow[]>`
      SELECT o.id, o.name, o.created_by, o.created_at, o.updated_at,
             o.billing_plan_id, o.billing_period, o.billing_seats, o.paid_until
      FROM ${sql.identifier(getTable("organizations"))} o
      JOIN ${sql.identifier(getTable("organization_members"))} m ON m.org_id = o.id
      WHERE m.user_id = ${userId}
      ORDER BY o.created_at ASC
    `;
    return rows.map(orgFromRow);
  }
  const data = await readData();
  const ids = new Set(data.members.filter(member => member.userId === userId).map(member => member.orgId));
  return data.organizations.filter(org => ids.has(org.id));
}

export async function getOrganization(orgId: string): Promise<Organization | null> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<OrgRow[]>`
      SELECT id, name, created_by, created_at, updated_at,
             billing_plan_id, billing_period, billing_seats, paid_until
      FROM ${sql.identifier(getTable("organizations"))}
      WHERE id = ${orgId}
      LIMIT 1
    `;
    return rows[0] ? orgFromRow(rows[0]) : null;
  }
  const data = await readData();
  return data.organizations.find(org => org.id === orgId) ?? null;
}

/** Все организации платформы: нужен только кабинету владельца для контроля оплат. */
export async function listAllOrganizations(): Promise<Organization[]> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<OrgRow[]>`
      SELECT id, name, created_by, created_at, updated_at,
             billing_plan_id, billing_period, billing_seats, paid_until
      FROM ${sql.identifier(getTable("organizations"))}
      ORDER BY created_at DESC
    `;
    return rows.map(orgFromRow);
  }
  const data = await readData();
  return [...data.organizations].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function createOrganization(input: { name: string; userId: string }): Promise<Organization> {
  const now = new Date().toISOString();
  const trialUntil = new Date(Date.parse(now) + TRIAL_DAYS * DAY_MS).toISOString();
  // Новая компания сразу получает 14-дневный пробный доступ: иначе первый экран компании был бы пуст.
  const org: Organization = {
    id: `org_${randomUUID()}`, name: input.name, createdBy: input.userId, createdAt: now, updatedAt: now,
    billingPlanId: "pilot", billingPeriod: "pilot", billingSeats: 5, paidUntil: trialUntil,
  };
  const member: OrganizationMember = { orgId: org.id, userId: input.userId, email: "", role: "owner", addedAt: now, addedBy: input.userId };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("organizations"))}
        (id, name, created_by, created_at, updated_at, billing_plan_id, billing_period, billing_seats, paid_until)
      VALUES (${org.id}, ${org.name}, ${org.createdBy}, ${org.createdAt}, ${org.updatedAt},
        ${org.billingPlanId}, ${org.billingPeriod}, ${org.billingSeats}, ${org.paidUntil})
    `;
    await sql`
      INSERT INTO ${sql.identifier(getTable("organization_members"))} (org_id, user_id, role, added_at, added_by)
      VALUES (${member.orgId}, ${member.userId}, ${member.role}, ${member.addedAt}, ${member.addedBy})
    `;
    return org;
  }
  const data = await readData();
  data.organizations.push(org);
  data.members.push(member);
  await writeData(data);
  return org;
}

export async function renameOrganization(orgId: string, name: string): Promise<void> {
  const now = new Date().toISOString();
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`UPDATE ${sql.identifier(getTable("organizations"))} SET name = ${name}, updated_at = ${now} WHERE id = ${orgId}`;
    return;
  }
  const data = await readData();
  const org = data.organizations.find(item => item.id === orgId);
  if (org) { org.name = name; org.updatedAt = now; }
  await writeData(data);
}

/** Меняет тариф, места и срок оплаты компании. */
export async function updateOrganizationBilling(
  orgId: string,
  patch: { billingPlanId: string; billingPeriod: string; billingSeats: number; paidUntil: string | null },
): Promise<Organization | null> {
  const now = new Date().toISOString();
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<OrgRow[]>`
      UPDATE ${sql.identifier(getTable("organizations"))}
      SET billing_plan_id = ${patch.billingPlanId}, billing_period = ${patch.billingPeriod},
          billing_seats = ${patch.billingSeats}, paid_until = ${patch.paidUntil}, updated_at = ${now}
      WHERE id = ${orgId}
      RETURNING id, name, created_by, created_at, updated_at, billing_plan_id, billing_period, billing_seats, paid_until
    `;
    return rows[0] ? orgFromRow(rows[0]) : null;
  }
  const data = await readData();
  const org = data.organizations.find(item => item.id === orgId);
  if (!org) return null;
  Object.assign(org, patch, { updatedAt: now });
  await writeData(data);
  return org;
}

// ─── Участники и роли ──────────────────────────────────────────────────────────

export async function listOrgMembers(orgId: string): Promise<OrganizationMember[]> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<MemberRow[]>`
      SELECT org_id, user_id, role, added_at, added_by
      FROM ${sql.identifier(getTable("organization_members"))}
      WHERE org_id = ${orgId}
      ORDER BY added_at ASC
    `;
    return rows.map(memberFromRow);
  }
  const data = await readData();
  return data.members.filter(member => member.orgId === orgId).sort((a, b) => a.addedAt.localeCompare(b.addedAt));
}

export async function getOrgMember(orgId: string, userId: string): Promise<OrganizationMember | null> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<MemberRow[]>`
      SELECT org_id, user_id, role, added_at, added_by
      FROM ${sql.identifier(getTable("organization_members"))}
      WHERE org_id = ${orgId} AND user_id = ${userId}
      LIMIT 1
    `;
    return rows[0] ? memberFromRow(rows[0]) : null;
  }
  const data = await readData();
  return data.members.find(member => member.orgId === orgId && member.userId === userId) ?? null;
}

export async function addOrgMember(input: { orgId: string; userId: string; role: OrgRole; addedBy: string }): Promise<OrganizationMember> {
  const member: OrganizationMember = { orgId: input.orgId, userId: input.userId, email: "", role: input.role, addedAt: new Date().toISOString(), addedBy: input.addedBy };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("organization_members"))} (org_id, user_id, role, added_at, added_by)
      VALUES (${member.orgId}, ${member.userId}, ${member.role}, ${member.addedAt}, ${member.addedBy})
      ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role
    `;
    return member;
  }
  const data = await readData();
  const existing = data.members.find(item => item.orgId === member.orgId && item.userId === member.userId);
  if (existing) existing.role = member.role;
  else data.members.push(member);
  await writeData(data);
  return member;
}

export async function updateOrgMemberRole(orgId: string, userId: string, role: OrgRole): Promise<boolean> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<Array<{ user_id: string }>>`
      UPDATE ${sql.identifier(getTable("organization_members"))}
      SET role = ${role}
      WHERE org_id = ${orgId} AND user_id = ${userId}
      RETURNING user_id
    `;
    return Boolean(rows[0]?.user_id);
  }
  const data = await readData();
  const member = data.members.find(item => item.orgId === orgId && item.userId === userId);
  if (!member) return false;
  member.role = role;
  await writeData(data);
  return true;
}

export async function removeOrgMember(orgId: string, userId: string): Promise<boolean> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<Array<{ user_id: string }>>`
      DELETE FROM ${sql.identifier(getTable("organization_members"))}
      WHERE org_id = ${orgId} AND user_id = ${userId}
      RETURNING user_id
    `;
    return Boolean(rows[0]?.user_id);
  }
  const data = await readData();
  const before = data.members.length;
  data.members = data.members.filter(item => !(item.orgId === orgId && item.userId === userId));
  const removed = data.members.length !== before;
  if (removed) await writeData(data);
  return removed;
}

// ─── Проекты организации ───────────────────────────────────────────────────────

export async function listOrgProjects(orgId: string): Promise<OrganizationProject[]> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<ProjectRow[]>`
      SELECT org_id, project_id, added_at, added_by
      FROM ${sql.identifier(getTable("organization_projects"))}
      WHERE org_id = ${orgId}
      ORDER BY added_at DESC
    `;
    return rows.map(projectFromRow);
  }
  const data = await readData();
  return data.projects.filter(project => project.orgId === orgId).sort((a, b) => b.addedAt.localeCompare(a.addedAt));
}

export async function getOrganizationProject(projectId: string): Promise<OrganizationProject | null> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<ProjectRow[]>`
      SELECT org_id, project_id, added_at, added_by
      FROM ${sql.identifier(getTable("organization_projects"))}
      WHERE project_id = ${projectId}
      LIMIT 1
    `;
    return rows[0] ? projectFromRow(rows[0]) : null;
  }
  const data = await readData();
  return data.projects.find(project => project.projectId === projectId) ?? null;
}

export async function attachOrgProject(input: { orgId: string; projectId: string; addedBy: string }): Promise<OrganizationProject> {
  const link: OrganizationProject = { orgId: input.orgId, projectId: input.projectId, addedAt: new Date().toISOString(), addedBy: input.addedBy };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("organization_projects"))} (org_id, project_id, added_at, added_by)
      VALUES (${link.orgId}, ${link.projectId}, ${link.addedAt}, ${link.addedBy})
    `;
    return link;
  }
  const data = await readData();
  data.projects.push(link);
  await writeData(data);
  return link;
}

export async function detachOrgProject(orgId: string, projectId: string): Promise<boolean> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<Array<{ project_id: string }>>`
      DELETE FROM ${sql.identifier(getTable("organization_projects"))}
      WHERE org_id = ${orgId} AND project_id = ${projectId}
      RETURNING project_id
    `;
    return Boolean(rows[0]?.project_id);
  }
  const data = await readData();
  const before = data.projects.length;
  data.projects = data.projects.filter(item => !(item.orgId === orgId && item.projectId === projectId));
  const removed = data.projects.length !== before;
  if (removed) await writeData(data);
  return removed;
}

/** Все id проектов, привязанных к компаниям: личный список проектов их не показывает. */
export async function listAllOrganizationProjectIds(): Promise<string[]> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<Array<{ project_id: string }>>`
      SELECT project_id FROM ${sql.identifier(getTable("organization_projects"))}
    `;
    return rows.map(row => row.project_id);
  }
  const data = await readData();
  return data.projects.map(project => project.projectId);
}

/** Проекты всех организаций пользователя: для общего списка проектов и роли редактора. */
export async function listOrganizationProjectsForUser(userId: string): Promise<Array<{ projectId: string; orgId: string; role: OrgRole }>> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<Array<{ project_id: string; org_id: string; role: string }>>`
      SELECT p.project_id, p.org_id, m.role
      FROM ${sql.identifier(getTable("organization_projects"))} p
      JOIN ${sql.identifier(getTable("organization_members"))} m ON m.org_id = p.org_id
      WHERE m.user_id = ${userId}
    `;
    return rows.map(row => ({ projectId: row.project_id, orgId: row.org_id, role: orgRole(row.role) }));
  }
  const data = await readData();
  const orgRoles = new Map(data.members.filter(member => member.userId === userId).map(member => [member.orgId, member.role]));
  return data.projects
    .filter(project => orgRoles.has(project.orgId))
    .map(project => ({ projectId: project.projectId, orgId: project.orgId, role: orgRoles.get(project.orgId) as OrgRole }));
}

/** Доступ к проекту через организацию: проект привязан к компании, где пользователь участник. */
export async function organizationProjectAccess(projectId: string, userId: string): Promise<{ orgId: string; role: OrgRole } | null> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<Array<{ org_id: string; role: string }>>`
      SELECT p.org_id, m.role
      FROM ${sql.identifier(getTable("organization_projects"))} p
      JOIN ${sql.identifier(getTable("organization_members"))} m ON m.org_id = p.org_id
      WHERE p.project_id = ${projectId} AND m.user_id = ${userId}
      LIMIT 1
    `;
    return rows[0] ? { orgId: rows[0].org_id, role: orgRole(rows[0].role) } : null;
  }
  const data = await readData();
  const link = data.projects.find(project => project.projectId === projectId);
  if (!link) return null;
  const member = data.members.find(item => item.orgId === link.orgId && item.userId === userId);
  return member ? { orgId: link.orgId, role: member.role } : null;
}

// ─── Счета и акты ──────────────────────────────────────────────────────────────

export async function listOrgInvoices(orgId: string): Promise<OrganizationInvoice[]> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<InvoiceRow[]>`
      SELECT id, org_id, number, legal_name, inn, kpp, amount_rub, description, status,
             created_by, created_at, issued_at, paid_at, act_number, act_date,
             plan_id, plan_name, period, period_months, seats, credits, buyer_address, buyer_signatory, seller_json,
             payment_claimed_at, payment_claimed_by, paid_confirmed_by, payment_reference, receipt_number, receipt_issued_at
      FROM ${sql.identifier(getTable("organization_invoices"))}
      WHERE org_id = ${orgId}
      ORDER BY created_at DESC
    `;
    return rows.map(invoiceFromRow);
  }
  const data = await readData();
  return data.invoices.filter(invoice => invoice.orgId === orgId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export type CreateOrgInvoiceInput = {
  orgId: string;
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
  /** Количество кредитов для счёта на докупку; 0 или не задано — обычный счёт за тариф. */
  credits?: number;
  seller: CompanySeller;
  createdBy: string;
};

export async function createOrgInvoice(input: CreateOrgInvoiceInput): Promise<OrganizationInvoice> {
  const now = new Date().toISOString();
  const existing = await listOrgInvoices(input.orgId);
  const year = new Date().getFullYear();
  const sequence = existing.filter(invoice => invoice.number.startsWith(`СЧ-${year}-`)).length + 1;
  const invoice: OrganizationInvoice = {
    id: `inv_${randomUUID()}`,
    orgId: input.orgId,
    number: `СЧ-${year}-${String(sequence).padStart(4, "0")}`,
    legalName: input.legalName,
    inn: input.inn,
    kpp: input.kpp,
    buyerAddress: input.buyerAddress,
    buyerSignatory: input.buyerSignatory,
    amountRub: input.amountRub,
    description: input.description,
    planId: input.planId,
    planName: input.planName,
    period: input.period,
    periodMonths: input.periodMonths,
    seats: input.seats,
    credits: Math.max(0, Math.round(Number(input.credits) || 0)),
    seller: { ...input.seller },
    status: "issued",
    createdBy: input.createdBy,
    createdAt: now,
    issuedAt: now,
    paidAt: null,
    actNumber: "",
    actDate: null,
    paymentClaimedAt: null,
    paymentClaimedBy: "",
    paidConfirmedBy: "",
    paymentReference: "",
    receiptNumber: "",
    receiptIssuedAt: null,
  };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("organization_invoices"))}
        (id, org_id, number, legal_name, inn, kpp, amount_rub, description, status, created_by, created_at, issued_at,
         paid_at, act_number, act_date, plan_id, plan_name, period, period_months, seats, credits, buyer_address, buyer_signatory,
         seller_json, payment_claimed_at, payment_claimed_by, paid_confirmed_by, payment_reference, receipt_number, receipt_issued_at)
      VALUES (${invoice.id}, ${invoice.orgId}, ${invoice.number}, ${invoice.legalName}, ${invoice.inn}, ${invoice.kpp},
        ${invoice.amountRub}, ${invoice.description}, ${invoice.status}, ${invoice.createdBy}, ${invoice.createdAt},
        ${invoice.issuedAt}, NULL, '', NULL, ${invoice.planId}, ${invoice.planName}, ${invoice.period}, ${invoice.periodMonths},
        ${invoice.seats}, ${invoice.credits}, ${invoice.buyerAddress}, ${invoice.buyerSignatory}, ${JSON.stringify(invoice.seller)},
        NULL, '', '', '', '', NULL)
    `;
    return invoice;
  }
  const data = await readData();
  data.invoices.push(invoice);
  await writeData(data);
  return invoice;
}

/** Компания нажала «Я оплатил»: счёт ждёт проверки поступления денег владельцем платформы. */
export async function claimOrgInvoicePayment(orgId: string, invoiceId: string, userId: string): Promise<OrganizationInvoice | null> {
  const invoices = await listOrgInvoices(orgId);
  const current = invoices.find(invoice => invoice.id === invoiceId);
  if (!current || current.status !== "issued") return null;
  if (current.paymentClaimedAt) return current;
  const now = new Date().toISOString();
  const updated: OrganizationInvoice = { ...current, paymentClaimedAt: now, paymentClaimedBy: userId };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      UPDATE ${sql.identifier(getTable("organization_invoices"))}
      SET payment_claimed_at = ${now}, payment_claimed_by = ${userId}
      WHERE id = ${invoiceId} AND org_id = ${orgId} AND status = 'issued' AND payment_claimed_at IS NULL
    `;
    return updated;
  }
  const data = await readData();
  const index = data.invoices.findIndex(invoice => invoice.id === invoiceId && invoice.orgId === orgId);
  if (index >= 0) data.invoices[index] = updated;
  await writeData(data);
  return updated;
}

export async function markOrgInvoicePaid(
  orgId: string,
  invoiceId: string,
  options: { confirmedBy?: string; paymentReference?: string } = {},
): Promise<OrganizationInvoice | null> {
  const invoices = await listOrgInvoices(orgId);
  const current = invoices.find(invoice => invoice.id === invoiceId);
  if (!current) return null;
  if (current.status === "paid") return current;
  if (current.status === "canceled") return null;
  const now = new Date().toISOString();
  const year = new Date().getFullYear();
  const actSequence = invoices.filter(invoice => invoice.actNumber.startsWith(`АКТ-${year}-`)).length + 1;
  const actNumber = `АКТ-${year}-${String(actSequence).padStart(4, "0")}`;
  const updated: OrganizationInvoice = {
    ...current,
    status: "paid",
    paidAt: now,
    actNumber,
    actDate: now,
    paidConfirmedBy: options.confirmedBy ?? current.paidConfirmedBy,
    paymentReference: options.paymentReference ?? current.paymentReference,
  };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      UPDATE ${sql.identifier(getTable("organization_invoices"))}
      SET status = 'paid', paid_at = ${now}, act_number = ${actNumber}, act_date = ${now},
          paid_confirmed_by = ${updated.paidConfirmedBy}, payment_reference = ${updated.paymentReference}
      WHERE id = ${invoiceId} AND org_id = ${orgId} AND status = 'issued'
    `;
    return updated;
  }
  const data = await readData();
  const index = data.invoices.findIndex(invoice => invoice.id === invoiceId && invoice.orgId === orgId);
  if (index >= 0) data.invoices[index] = updated;
  await writeData(data);
  return updated;
}

export async function setOrgInvoiceReceipt(orgId: string, invoiceId: string, receiptNumber: string): Promise<OrganizationInvoice | null> {
  const invoices = await listOrgInvoices(orgId);
  const current = invoices.find(invoice => invoice.id === invoiceId);
  if (!current || current.status !== "paid") return null;
  const now = new Date().toISOString();
  const updated: OrganizationInvoice = { ...current, receiptNumber: receiptNumber.trim().slice(0, 100), receiptIssuedAt: now };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      UPDATE ${sql.identifier(getTable("organization_invoices"))}
      SET receipt_number = ${updated.receiptNumber}, receipt_issued_at = ${now}
      WHERE id = ${invoiceId} AND org_id = ${orgId} AND status = 'paid'
    `;
    return updated;
  }
  const data = await readData();
  const index = data.invoices.findIndex(invoice => invoice.id === invoiceId && invoice.orgId === orgId);
  if (index >= 0) data.invoices[index] = updated;
  await writeData(data);
  return updated;
}

export async function cancelOrgInvoice(orgId: string, invoiceId: string): Promise<OrganizationInvoice | null> {
  const invoices = await listOrgInvoices(orgId);
  const current = invoices.find(invoice => invoice.id === invoiceId);
  if (!current || current.status !== "issued") return null;
  const updated: OrganizationInvoice = { ...current, status: "canceled" };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      UPDATE ${sql.identifier(getTable("organization_invoices"))}
      SET status = 'canceled'
      WHERE id = ${invoiceId} AND org_id = ${orgId} AND status = 'issued'
    `;
    return updated;
  }
  const data = await readData();
  const index = data.invoices.findIndex(invoice => invoice.id === invoiceId && invoice.orgId === orgId);
  if (index >= 0) data.invoices[index] = updated;
  await writeData(data);
  return updated;
}

// ─── Журнал действий ───────────────────────────────────────────────────────────

export async function appendOrgAudit(input: {
  orgId: string; actorId: string; actorEmail: string; action: string; target?: string; details?: Record<string, unknown>;
}): Promise<void> {
  const entry: OrganizationAuditEntry = {
    id: `oa_${randomUUID()}`,
    orgId: input.orgId,
    at: new Date().toISOString(),
    actorId: input.actorId,
    actorEmail: input.actorEmail,
    action: input.action,
    target: input.target ?? "",
    details: input.details ?? {},
  };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("organization_audit"))}
        (id, org_id, at, actor_id, actor_email, action, target, details_json)
      VALUES (${entry.id}, ${entry.orgId}, ${entry.at}, ${entry.actorId}, ${entry.actorEmail},
        ${entry.action}, ${entry.target}, ${JSON.stringify(entry.details)})
    `;
    return;
  }
  const data = await readData();
  data.audit.push(entry);
  await writeData(data);
}

/**
 * Журнал JSON-режима от новых к старым. При одинаковом `at` (несколько записей в одну
 * миллисекунду) новые идут первыми: порядок массива — это порядок добавления записей.
 */
function auditNewestFirst(entries: OrganizationAuditEntry[], orgId: string): OrganizationAuditEntry[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .filter(item => item.entry.orgId === orgId)
    .sort((a, b) => b.entry.at.localeCompare(a.entry.at) || b.index - a.index)
    .map(item => item.entry);
}

export async function listOrgAudit(orgId: string, limit = 100): Promise<OrganizationAuditEntry[]> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<AuditRow[]>`
      SELECT id, org_id, at, actor_id, actor_email, action, target, details_json
      FROM ${sql.identifier(getTable("organization_audit"))}
      WHERE org_id = ${orgId}
      ORDER BY at DESC
      LIMIT ${limit}
    `;
    return rows.map(auditFromRow);
  }
  const data = await readData();
  return auditNewestFirst(data.audit, orgId).slice(0, limit);
}

/** Весь журнал компании без ограничения: нужен для выгрузки CSV. */
export async function listOrgAuditAll(orgId: string): Promise<OrganizationAuditEntry[]> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<AuditRow[]>`
      SELECT id, org_id, at, actor_id, actor_email, action, target, details_json
      FROM ${sql.identifier(getTable("organization_audit"))}
      WHERE org_id = ${orgId}
      ORDER BY at DESC
    `;
    return rows.map(auditFromRow);
  }
  const data = await readData();
  return auditNewestFirst(data.audit, orgId);
}

// ─── Пилот ─────────────────────────────────────────────────────────────────────

export async function getOrgPilot(orgId: string): Promise<OrganizationPilot | null> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<PilotRow[]>`
      SELECT org_id, department, starts_at, ends_at, started_by
      FROM ${sql.identifier(getTable("organization_pilots"))}
      WHERE org_id = ${orgId}
      LIMIT 1
    `;
    return rows[0] ? pilotFromRow(rows[0]) : null;
  }
  const data = await readData();
  return data.pilots.find(pilot => pilot.orgId === orgId) ?? null;
}

export async function startOrgPilot(input: { orgId: string; department: string; startedBy: string }): Promise<OrganizationPilot> {
  const startsAt = new Date();
  const endsAt = new Date(startsAt.getTime() + 14 * 24 * 60 * 60 * 1000);
  const pilot: OrganizationPilot = {
    orgId: input.orgId,
    department: input.department,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
    startedBy: input.startedBy,
  };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("organization_pilots"))} (org_id, department, starts_at, ends_at, started_by)
      VALUES (${pilot.orgId}, ${pilot.department}, ${pilot.startsAt}, ${pilot.endsAt}, ${pilot.startedBy})
      ON CONFLICT (org_id) DO UPDATE SET
        department = EXCLUDED.department, starts_at = EXCLUDED.starts_at,
        ends_at = EXCLUDED.ends_at, started_by = EXCLUDED.started_by
    `;
    return pilot;
  }
  const data = await readData();
  const existing = data.pilots.find(item => item.orgId === pilot.orgId);
  if (existing) Object.assign(existing, pilot);
  else data.pilots.push(pilot);
  await writeData(data);
  return pilot;
}
