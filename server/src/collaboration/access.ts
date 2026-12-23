import type { FastifyReply, FastifyRequest } from "fastify";
import { requireUser } from "../auth/auth.js";
import { getUser } from "../auth/auth-store.js";
import { getProject, listProjects, type Project } from "../project-store.js";
import { listOrganizationProjectsForUser, listOrganizationsForUser } from "../organizations/store.js";
import { projectBillingSubject } from "../organizations/subject.js";
import { listMembershipsForUser } from "./store.js";
import {
  accessRefusal,
  organizationProjectMode,
  roleForProject,
  type ProjectAccessAction,
  type ProjectRole,
} from "./access-core.js";

export type { ProjectAccessAction, ProjectRole };
export { roleForProject, canEditProject, canManageProject, requestNeedsWrite, actionForMethod, accessRefusal } from "./access-core.js";

export type ProjectAccess = {
  project: Project;
  role: ProjectRole;
  /** Внутренний id владельца: от него работают песочница, секреты и архив. */
  ownerId: string;
  /** Биллинговый субъект: `org:<id>` для проекта компании, иначе id владельца. */
  billingSubjectId: string;
  organizationId: string | null;
  actor: { id: string; email: string };
};

/**
 * Единая проверка доступа к проекту с учётом ролей. Возвращает 404, если проекта
 * нет, и 403, если роли не хватает. Для маршрутов, где нужен только id владельца
 * (старые проверки `project.userId !== user.id`), удобно брать `access.ownerId`.
 */
export async function requireProjectAccess(
  request: FastifyRequest,
  reply: FastifyReply,
  projectId: string,
  action: ProjectAccessAction = "read",
): Promise<ProjectAccess | null> {
  const user = await requireUser(request, reply);
  if (!user) return null;
  const project = await getProject(projectId);
  if (!project) {
    void reply.code(404).send({ error: "Проект не найден" });
    return null;
  }
  const role = await roleForProject(project, user.id);
  // Чужой проект (пользователь не участник) отвечает 404, а не 403: само существование
  // чужого проекта не должно становиться утечкой. 403 получают только участники без нужной роли.
  if (!role) {
    void reply.code(404).send({ error: "Проект не найден" });
    return null;
  }
  const refusal = accessRefusal(role, action);
  if (refusal) {
    // Просрочка оплаты компании: понятное сообщение вместо «только владелец проекта».
    const orgMode = await organizationProjectMode(project.id).catch(() => null);
    if (orgMode === "readonly") {
      void reply.code(403).send({
        error: "Оплата компании просрочена: проект доступен только для просмотра.",
        code: "ORG_PAYMENT_REQUIRED",
      });
      return null;
    }
    void reply.code(refusal.status).send({ error: refusal.error, code: refusal.code });
    return null;
  }
  const billing = await projectBillingSubject(project);
  return {
    project,
    role: role!,
    ownerId: project.userId,
    billingSubjectId: billing.subject,
    organizationId: billing.organizationId,
    actor: { id: user.id, email: user.email },
  };
}

export type SharedProject = Project & {
  accessRole: ProjectRole;
  shared: boolean;
  ownerId: string;
  ownerEmail: string | null;
  /** Компания проекта: её название показывает панель, а `null` — проект личный. */
  organizationId?: string | null;
  organizationName?: string | null;
};

/** Свои проекты плюс проекты, куда пользователя добавили участником. */
export async function listAccessibleProjects(userId: string): Promise<SharedProject[]> {
  const [owned, memberships, orgs] = await Promise.all([
    listProjects(userId),
    listMembershipsForUser(userId),
    listOrganizationsForUser(userId).catch(() => []),
  ]);
  const orgNames = new Map(orgs.map(org => [org.id, org.name]));
  const owner = await getUser(userId).catch(() => null);
  const result: SharedProject[] = [];
  const seen = new Set(owned.map(project => project.id));
  for (const project of owned) {
    const mode = await organizationProjectMode(project.id);
    if (mode === "billing_only") continue;
    result.push({
      ...project,
      accessRole: mode === "readonly" ? "viewer" : "owner",
      shared: false,
      ownerId: project.userId,
      ownerEmail: owner?.email ?? null,
      organizationId: null,
      organizationName: null,
    });
  }
  for (const membership of memberships) {
    if (seen.has(membership.projectId)) continue;
    const project = await getProject(membership.projectId);
    if (!project || project.userId === userId) continue;
    seen.add(project.id);
    const mode = await organizationProjectMode(project.id);
    if (mode === "billing_only") continue;
    const projectOwner = await getUser(project.userId).catch(() => null);
    result.push({
      ...project,
      accessRole: mode === "readonly" ? "viewer" : membership.role,
      shared: true,
      ownerId: project.userId,
      ownerEmail: projectOwner?.email ?? null,
      organizationId: null,
      organizationName: null,
    });
  }
  // Проекты компаний пользователя: видны всем участникам компании, включая создателя,
  // даже если он уже не участник (тогда проекта в списке нет) или его личный список пуст.
  const orgProjects = await listOrganizationProjectsForUser(userId).catch(() => []);
  for (const link of orgProjects) {
    if (seen.has(link.projectId)) continue;
    const project = await getProject(link.projectId);
    if (!project) continue;
    seen.add(project.id);
    const mode = await organizationProjectMode(project.id);
    if (mode === "billing_only") continue;
    const projectOwner = await getUser(project.userId).catch(() => null);
    const companyRole: ProjectRole = link.role === "member" ? "editor" : "owner";
    result.push({
      ...project,
      accessRole: mode === "readonly" ? "viewer" : companyRole,
      shared: true,
      ownerId: project.userId,
      ownerEmail: projectOwner?.email ?? null,
      organizationId: link.orgId,
      organizationName: orgNames.get(link.orgId) ?? null,
    });
  }
  result.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  return result;
}
