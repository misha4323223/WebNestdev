import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireUser } from "../auth/auth.js";
import { accountPlanFor } from "../billing/store.js";
import { planAllows, planFeatureMessage } from "../account/entitlements.js";
import { findUserByEmail, getUser } from "../auth/auth-store.js";
import { transferProjectStorage } from "../account/storage-quota.js";
import { transferSiteOwners } from "../hosting/site-store.js";
import { getProject, syncProjectCounter } from "../project-store.js";
import { orgSubjectId } from "./subject.js";
import {
  addOrgMember,
  appendOrgAudit,
  attachOrgProject,
  cancelOrgInvoice,
  createOrganization,
  detachOrgProject,
  getOrgMember,
  getOrgPilot,
  getOrganization,
  getOrganizationProject,
  listOrgAudit,
  listOrgAuditAll,
  listOrgInvoices,
  listOrgMembers,
  listOrgProjects,
  listOrganizationsForUser,
  removeOrgMember,
  renameOrganization,
  updateOrgMemberRole,
} from "./store.js";
import {
  BillingError,
  claimCompanyInvoice,
  companyBillingView,
  companyRestrictedReason,
  createCompanyInvoice,
} from "./billing.js";
import { companyLimits, pilotPhaseStatus } from "./billing-state.js";
import { createCompanyCreditInvoice } from "./credit-topup.js";
import { auditExportFilename, renderOrganizationAuditCsv } from "./audit-export.js";
import { getCompanyBillingSettings } from "./billing-settings.js";
import { hasActiveEnterpriseAccess } from "./enterprise-access.js";
import type { OrgRole, Organization } from "./types.js";

const orgName = z.object({ name: z.string().trim().min(2).max(120) });
const memberInput = z.object({
  email: z.string().email().max(200),
  role: z.enum(["admin", "member"]).optional(),
});
const memberRole = z.object({ role: z.enum(["admin", "member"]) });
const projectInput = z.object({ projectId: z.string().min(1).max(120) });
const invoiceBuyerFields = {
  legalName: z.string().trim().min(2).max(200),
  inn: z.string().trim().regex(/^\d{10}(\d{2})?$/, "ИНН должен содержать 10 или 12 цифр"),
  kpp: z.string().trim().regex(/^\d{9}$/).or(z.literal("")).optional(),
  buyerAddress: z.string().trim().max(300).optional(),
  buyerSignatory: z.string().trim().max(160).optional(),
};
const invoiceInput = z.object({
  planId: z.string().trim().min(1).max(64),
  period: z.enum(["month", "year"]),
  ...invoiceBuyerFields,
});
const creditInvoiceInput = z.object({
  credits: z.coerce.number().int().min(1).max(1_000_000),
  ...invoiceBuyerFields,
});
const auditExportQuery = z.object({ locale: z.enum(["ru", "en"]).optional() });

type OrgAccess = { userId: string; email: string; role: OrgRole; org: Organization };

function roleAllows(role: OrgRole, needed: "read" | "manage" | "owner"): boolean {
  if (needed === "read") return true;
  if (needed === "manage") return role === "owner" || role === "admin";
  return role === "owner";
}

/**
 * Компании и отделы входят в командный «Премиум» и «Интерпрайз»; в «Старте» и «Плюсе» их нет.
 * Отдельно пускаем по активному доступу к «Интерпрайзу», выданному по почте: он не меняет
 * личный тариф, а только открывает компании, чтобы клиент сам выбрал тариф и выставил счёт.
 */
async function requireCompanyWorkspace(request: FastifyRequest, reply: FastifyReply) {
  const user = await requireUser(request, reply);
  if (!user) return null;
  const plan = await accountPlanFor(user.id);
  if (!planAllows(plan, "companyWorkspace")) {
    const hasAccess = await hasActiveEnterpriseAccess(user.id, user.email).catch(() => false);
    if (!hasAccess) {
      void reply.code(403).send({ error: planFeatureMessage(plan, "companyWorkspace"), code: "PLAN_FEATURE_REQUIRED" });
      return null;
    }
  }
  return user;
}

async function requireOrg(
  request: FastifyRequest,
  reply: FastifyReply,
  orgId: string,
  needed: "read" | "manage" | "owner",
  options: { allowRestricted?: boolean } = {},
): Promise<OrgAccess | null> {
  const user = await requireCompanyWorkspace(request, reply);
  if (!user) return null;
  const org = await getOrganization(orgId);
  if (!org) {
    void reply.code(404).send({ error: "Организация не найдена" });
    return null;
  }
  const member = await getOrgMember(orgId, user.id);
  if (!member) {
    // Чужая организация отвечает 404, как и чужой проект: её существование не утечка.
    void reply.code(404).send({ error: "Организация не найдена" });
    return null;
  }
  if (!roleAllows(member.role, needed)) {
    void reply.code(403).send({
      error: needed === "owner" ? "Это действие доступно только владельцу компании." : "Недостаточно прав в компании.",
      code: needed === "owner" ? "ORG_OWNER_ONLY" : "ORG_FORBIDDEN",
    });
    return null;
  }
  if (!options.allowRestricted) {
    const reason = await companyRestrictedReason(org);
    if (reason) {
      void reply.code(403).send({ error: reason, code: "ORG_PAYMENT_REQUIRED" });
      return null;
    }
  }
  return { userId: user.id, email: user.email, role: member.role, org };
}

async function detail(orgId: string, access: OrgAccess) {
  const [org, membersRaw, projectsRaw, invoices, audit, pilot, billing] = await Promise.all([
    getOrganization(orgId),
    listOrgMembers(orgId),
    listOrgProjects(orgId),
    listOrgInvoices(orgId),
    listOrgAudit(orgId, 100),
    getOrgPilot(orgId),
    companyBillingView(access.org),
  ]);
  if (!org) return null;
  const members = await Promise.all(membersRaw.map(async member => {
    const user = await getUser(member.userId).catch(() => null);
    return { ...member, email: user?.email ?? member.email };
  }));
  const projects = (await Promise.all(projectsRaw.map(async link => {
    const project = await getProject(link.projectId);
    if (!project) return null;
    const owner = await getUser(project.userId).catch(() => null);
    return {
      projectId: project.id,
      name: project.name,
      updatedAt: project.updatedAt,
      ownerId: project.userId,
      ownerEmail: owner?.email ?? null,
      canDetach: access.role !== "member" || project.userId === access.userId,
      attachedAt: link.addedAt,
    };
  }))).filter((item): item is NonNullable<typeof item> => item !== null);
  const canManage = roleAllows(access.role, "manage");
  return {
    organization: org,
    me: access.userId,
    role: access.role,
    canManage,
    canBill: canManage,
    members,
    projects,
    invoices: canManage ? invoices : [],
    audit: canManage ? audit : [],
    billing: canManage ? billing : null,
    pilot: pilot ? { ...pilot, status: pilotPhaseStatus(org, pilot) } : null,
  };
}

function billingRefusal(reply: FastifyReply, error: unknown) {
  if (error instanceof BillingError) {
    return reply.code(error.statusCode).send({ error: error.message, code: error.code });
  }
  throw error;
}

export async function registerOrganizationRoutes(app: FastifyInstance) {
  app.get("/api/organizations", async (request, reply) => {
    const user = await requireCompanyWorkspace(request, reply);
    if (!user) return;
    const orgs = await listOrganizationsForUser(user.id);
    const result = await Promise.all(orgs.map(async org => {
      const [member, members, projects] = await Promise.all([
        getOrgMember(org.id, user.id),
        listOrgMembers(org.id),
        listOrgProjects(org.id),
      ]);
      return { ...org, role: member?.role ?? "member", membersCount: members.length, projectsCount: projects.length };
    }));
    return { organizations: result };
  });

  app.post("/api/organizations", async (request, reply) => {
    const user = await requireCompanyWorkspace(request, reply);
    if (!user) return;
    const body = orgName.parse(request.body);
    const org = await createOrganization({ name: body.name, userId: user.id });
    await appendOrgAudit({ orgId: org.id, actorId: user.id, actorEmail: user.email, action: "organization.created", target: org.id, details: { name: org.name } });
    return reply.code(201).send({ organization: { ...org, role: "owner" } });
  });

  app.get("/api/organizations/:id", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const access = await requireOrg(request, reply, id, "read", { allowRestricted: true });
    if (!access) return;
    const value = await detail(id, access);
    if (!value) return reply.code(404).send({ error: "Организация не найдена" });
    return value;
  });

  app.patch("/api/organizations/:id", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const access = await requireOrg(request, reply, id, "manage");
    if (!access) return;
    const body = orgName.parse(request.body);
    await renameOrganization(id, body.name);
    await appendOrgAudit({ orgId: id, actorId: access.userId, actorEmail: access.email, action: "organization.renamed", target: id, details: { name: body.name } });
    const org = await getOrganization(id);
    return { organization: org };
  });

  app.post("/api/organizations/:id/members", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const access = await requireOrg(request, reply, id, "manage");
    if (!access) return;
    const body = memberInput.parse(request.body);
    const role: OrgRole = body.role ?? "member";
    if (role === "admin" && access.role !== "owner") {
      return reply.code(403).send({ error: "Назначать администраторов может только владелец компании.", code: "ORG_OWNER_ONLY" });
    }
    const settings = await getCompanyBillingSettings();
    const limits = companyLimits(access.org, settings);
    const members = await listOrgMembers(id);
    // Уровень «Интерпрайз» не ограничивает число мест: limits.seats === null.
    if (limits.seats !== null && members.length >= limits.seats) {
      return reply.code(409).send({
        error: `На текущем тарифе доступно мест: ${limits.seats}. Чтобы добавить сотрудника, перейдите на тариф больше.`,
        code: "ORG_SEAT_LIMIT",
        limit: limits.seats,
      });
    }
    const target = await findUserByEmail(body.email);
    if (!target) {
      return reply.code(404).send({ error: "Пользователь с такой почтой не найден. Он должен сначала зарегистрироваться в NestDev.", code: "USER_NOT_FOUND" });
    }
    if (await getOrgMember(id, target.id)) {
      return reply.code(409).send({ error: "Этот пользователь уже состоит в компании.", code: "ALREADY_MEMBER" });
    }
    await addOrgMember({ orgId: id, userId: target.id, role, addedBy: access.userId });
    await appendOrgAudit({ orgId: id, actorId: access.userId, actorEmail: access.email, action: "member.added", target: target.id, details: { email: target.email, role } });
    const value = await detail(id, access);
    return reply.code(201).send(value);
  });

  app.patch("/api/organizations/:id/members/:userId", async (request, reply) => {
    const { id, userId } = z.object({ id: z.string().min(1), userId: z.string().min(1) }).parse(request.params);
    const access = await requireOrg(request, reply, id, "owner");
    if (!access) return;
    const body = memberRole.parse(request.body);
    const target = await getOrgMember(id, userId);
    if (!target) return reply.code(404).send({ error: "Участник не найден" });
    if (target.role === "owner") return reply.code(400).send({ error: "Роль владельца компании изменить нельзя.", code: "OWNER_ROLE_LOCKED" });
    await updateOrgMemberRole(id, userId, body.role);
    await appendOrgAudit({ orgId: id, actorId: access.userId, actorEmail: access.email, action: "member.role_changed", target: userId, details: { role: body.role } });
    return await detail(id, access);
  });

  app.delete("/api/organizations/:id/members/:userId", async (request, reply) => {
    const { id, userId } = z.object({ id: z.string().min(1), userId: z.string().min(1) }).parse(request.params);
    const access = await requireOrg(request, reply, id, "read", { allowRestricted: true });
    if (!access) return;
    const target = await getOrgMember(id, userId);
    if (!target) return reply.code(404).send({ error: "Участник не найден" });
    if (target.role === "owner") return reply.code(400).send({ error: "Владельца компании нельзя удалить.", code: "OWNER_LOCKED" });
    const selfLeave = userId === access.userId;
    if (!selfLeave) {
      if (access.role === "member") return reply.code(403).send({ error: "Недостаточно прав в компании." });
      if (target.role === "admin" && access.role !== "owner") {
        return reply.code(403).send({ error: "Удалить администратора может только владелец компании." });
      }
      const reason = await companyRestrictedReason(access.org);
      if (reason) return reply.code(403).send({ error: reason, code: "ORG_PAYMENT_REQUIRED" });
    }
    await removeOrgMember(id, userId);
    await appendOrgAudit({ orgId: id, actorId: access.userId, actorEmail: access.email, action: selfLeave ? "member.left" : "member.removed", target: userId, details: { email: target.email } });
    if (selfLeave) return { ok: true, left: true };
    return await detail(id, access);
  });

  app.post("/api/organizations/:id/projects", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const access = await requireOrg(request, reply, id, "read");
    if (!access) return;
    const body = projectInput.parse(request.body);
    const project = await getProject(body.projectId);
    if (!project || project.userId !== access.userId) {
      // Привязывать к компании можно только свой проект: чужой проект не раскрываем.
      return reply.code(404).send({ error: "Проект не найден среди ваших проектов." });
    }
    const existing = await getOrganizationProject(project.id);
    if (existing) {
      return reply.code(409).send({
        error: existing.orgId === id ? "Проект уже привязан к этой компании." : "Проект уже привязан к другой компании.",
        code: "PROJECT_ALREADY_ATTACHED",
      });
    }
    const settings = await getCompanyBillingSettings();
    const limits = companyLimits(access.org, settings);
    const attached = await listOrgProjects(id);
    if (limits.projects > 0 && attached.length >= limits.projects) {
      return reply.code(409).send({
        error: `На текущем тарифе можно привязать проектов: ${limits.projects}. Чтобы добавить ещё, перейдите на тариф больше.`,
        code: "ORG_PROJECT_LIMIT",
        limit: limits.projects,
      });
    }
    await attachOrgProject({ orgId: id, projectId: project.id, addedBy: access.userId });
    // Проект переходит на биллинговый субъект компании: хранилище, сайты и релизы
    // переезжают к ней, а личный счётчик проектов создателя уменьшается.
    const subject = orgSubjectId(id);
    await transferProjectStorage([project.id], project.userId, subject)
      .catch(error => console.warn("[organizations] не удалось перенести хранилище проекта в компанию", error));
    await transferSiteOwners([project.id], project.userId, subject)
      .catch(error => console.warn("[organizations] не удалось перенести сайты проекта в компанию", error));
    await syncProjectCounter(project.userId)
      .catch(error => console.warn("[organizations] не удалось пересчитать счётчик проектов", error));
    await appendOrgAudit({ orgId: id, actorId: access.userId, actorEmail: access.email, action: "project.attached", target: project.id, details: { name: project.name } });
    return reply.code(201).send(await detail(id, access));
  });

  app.delete("/api/organizations/:id/projects/:projectId", async (request, reply) => {
    const { id, projectId } = z.object({ id: z.string().min(1), projectId: z.string().min(1) }).parse(request.params);
    const access = await requireOrg(request, reply, id, "read");
    if (!access) return;
    const link = await getOrganizationProject(projectId);
    if (!link || link.orgId !== id) return reply.code(404).send({ error: "Проект не привязан к компании." });
    const project = await getProject(projectId);
    const isProjectOwner = project?.userId === access.userId;
    if (!isProjectOwner && access.role === "member") {
      return reply.code(403).send({ error: "Отвязать проект может его владелец или руководитель компании." });
    }
    await detachOrgProject(id, projectId);
    // Проект возвращается в личный аккаунт создателя (project.userId): хранилище и сайты
    // переезжают обратно с субъекта компании на него.
    if (project) {
      const subject = orgSubjectId(id);
      await transferProjectStorage([projectId], subject, project.userId)
        .catch(error => console.warn("[organizations] не удалось вернуть хранилище проекта создателю", error));
      await transferSiteOwners([projectId], subject, project.userId)
        .catch(error => console.warn("[organizations] не удалось вернуть сайты проекта создателю", error));
      await syncProjectCounter(project.userId)
        .catch(error => console.warn("[organizations] не удалось пересчитать счётчик проектов", error));
    }
    await appendOrgAudit({ orgId: id, actorId: access.userId, actorEmail: access.email, action: "project.detached", target: projectId, details: { name: project?.name ?? "" } });
    return await detail(id, access);
  });

  app.post("/api/organizations/:id/invoices", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const access = await requireOrg(request, reply, id, "manage", { allowRestricted: true });
    if (!access) return;
    const body = invoiceInput.parse(request.body);
    try {
      const invoice = await createCompanyInvoice(access.org, {
        planId: body.planId,
        period: body.period,
        legalName: body.legalName,
        inn: body.inn,
        kpp: body.kpp ?? "",
        buyerAddress: body.buyerAddress ?? "",
        buyerSignatory: body.buyerSignatory ?? "",
        actor: { id: access.userId, email: access.email },
      });
      return reply.code(201).send({ invoice });
    } catch (error) {
      return billingRefusal(reply, error);
    }
  });

  app.post("/api/organizations/:id/credits/invoice", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const access = await requireOrg(request, reply, id, "manage", { allowRestricted: true });
    if (!access) return;
    const body = creditInvoiceInput.parse(request.body);
    try {
      const invoice = await createCompanyCreditInvoice(access.org, {
        credits: body.credits,
        legalName: body.legalName,
        inn: body.inn,
        kpp: body.kpp ?? "",
        buyerAddress: body.buyerAddress ?? "",
        buyerSignatory: body.buyerSignatory ?? "",
        actor: { id: access.userId, email: access.email },
      });
      return reply.code(201).send({ invoice });
    } catch (error) {
      return billingRefusal(reply, error);
    }
  });

  // Компания не может сама подтвердить оплату: только отметить «Я оплатил».
  app.post("/api/organizations/:id/invoices/:invoiceId/claim", async (request, reply) => {
    const { id, invoiceId } = z.object({ id: z.string().min(1), invoiceId: z.string().min(1) }).parse(request.params);
    const access = await requireOrg(request, reply, id, "manage", { allowRestricted: true });
    if (!access) return;
    try {
      const invoice = await claimCompanyInvoice(id, invoiceId, { id: access.userId, email: access.email });
      return { invoice };
    } catch (error) {
      return billingRefusal(reply, error);
    }
  });

  app.post("/api/organizations/:id/invoices/:invoiceId/cancel", async (request, reply) => {
    const { id, invoiceId } = z.object({ id: z.string().min(1), invoiceId: z.string().min(1) }).parse(request.params);
    const access = await requireOrg(request, reply, id, "manage", { allowRestricted: true });
    if (!access) return;
    const invoice = await cancelOrgInvoice(id, invoiceId);
    if (!invoice) return reply.code(409).send({ error: "Отменить можно только неоплаченный счёт." });
    await appendOrgAudit({ orgId: id, actorId: access.userId, actorEmail: access.email, action: "invoice.canceled", target: invoice.id, details: { number: invoice.number } });
    return { invoice };
  });

  app.get("/api/organizations/:id/audit", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const access = await requireOrg(request, reply, id, "manage", { allowRestricted: true });
    if (!access) return;
    return { audit: await listOrgAudit(id, 200) };
  });

  // Выгрузка всего журнала: владелец и администратор компании, в том числе при
  // просроченной оплате — журнал остаётся доступен для сверки.
  app.get("/api/organizations/:id/audit/export", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const access = await requireOrg(request, reply, id, "manage", { allowRestricted: true });
    if (!access) return;
    const query = auditExportQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "Язык выгрузки: ru или en." });
    const entries = await listOrgAuditAll(id);
    return reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="${auditExportFilename(id)}"`)
      .header("cache-control", "no-store")
      .send(renderOrganizationAuditCsv(entries, query.data.locale ?? "ru"));
  });
}
