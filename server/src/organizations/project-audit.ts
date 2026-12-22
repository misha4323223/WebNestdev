import { getUser } from "../auth/auth-store.js";
import { getProject } from "../project-store.js";
import { appendOrgAudit, getOrgMember, getOrganizationProject } from "./store.js";

/**
 * Действия в проектах компании: коммит, отправка в репозиторий, новый релиз и откат.
 * Пишутся в тот же журнал, что и действия участников и оплата, только если проект
 * привязан к компании. Ошибка журнала не должна отменять само действие пользователя.
 */
export type ProjectAuditActor = { id: string; email?: string };

export type ProjectAuditAction =
  | "project.committed"
  | "project.pushed"
  | "project.release.started"
  | "project.release.rollback";

async function resolveActorEmail(orgId: string, actorId: string, known?: string): Promise<string> {
  const email = known?.trim();
  if (email) return email;
  if (!actorId) return "";
  const member = await getOrgMember(orgId, actorId).catch(() => null);
  if (member?.email?.trim()) return member.email.trim();
  const user = await getUser(actorId).catch(() => null);
  return user?.email ?? "";
}

export async function logOrgProjectAction(input: {
  projectId: string;
  action: ProjectAuditAction;
  actor?: ProjectAuditActor;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    const link = await getOrganizationProject(input.projectId);
    if (!link) return;
    const project = await getProject(input.projectId).catch(() => null);
    const actorId = input.actor?.id || project?.userId || link.addedBy;
    const actorEmail = await resolveActorEmail(link.orgId, actorId, input.actor?.email);
    await appendOrgAudit({
      orgId: link.orgId,
      actorId,
      actorEmail,
      action: input.action,
      target: input.projectId,
      details: { name: project?.name ?? "", ...input.details },
    });
  } catch (error) {
    console.warn("[organizations] не удалось записать действие проекта в журнал", error);
  }
}
