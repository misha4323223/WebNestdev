import type { Project } from "../project-store.js";
import { organizationProjectAccess, getOrganizationProject } from "../organizations/store.js";
import { organizationAccessMode } from "../organizations/billing.js";
import { getMember } from "./store.js";

export type ProjectRole = "owner" | "editor" | "viewer";

export type ProjectAccessAction = "read" | "edit" | "owner";

/**
 * Режим оплаты компании, к которой привязан проект. `null` — проект личный
 * или компания оплачена. При просрочке чтение остаётся (readonly), а при
 * длительной просрочке проект скрывается (billing_only).
 */
export async function organizationProjectMode(projectId: string): Promise<"readonly" | "billing_only" | null> {
  let link: Awaited<ReturnType<typeof getOrganizationProject>>;
  try {
    link = await getOrganizationProject(projectId);
  } catch {
    // Сбой хранилища не должен превращать проект компании в личный: доступ закрываем.
    return "billing_only";
  }
  if (!link) return null;
  try {
    const mode = await organizationAccessMode(link.orgId);
    return mode === "full" ? null : mode;
  } catch {
    // Режим оплаты компании неизвестен — считаем доступ ограниченным, а не оплаченным.
    return "billing_only";
  }
}

/**
 * Роль пользователя в проекте. Владелец проверяется первым и без обращения к
 * хранилищу — это сохраняет прежнее поведение и тесты, где проект создаётся
 * напрямую в JSON без записей collaboration.
 */
export async function roleForProject(
  project: Pick<Project, "id" | "userId">,
  userId: string,
): Promise<ProjectRole | null> {
  if (!userId) return null;
  let link: Awaited<ReturnType<typeof getOrganizationProject>>;
  try {
    link = await getOrganizationProject(project.id);
  } catch {
    // Не знаем, принадлежит ли проект компании. При сбое хранилища отказываем в доступе:
    // иначе исключённый из компании создатель снова получил бы права владельца.
    return null;
  }
  let baseRole: ProjectRole | null;
  if (link) {
    // Проект компании принадлежит компании: доступ даёт только членство в ней.
    // Владелец и администратор компании управляют проектом, участник — редактор;
    // создатель, исключённый из компании, теряет доступ.
    const orgAccess = await organizationProjectAccess(project.id, userId).catch(() => null);
    if (!orgAccess) return null;
    baseRole = orgAccess.role === "member" ? "editor" : "owner";
  } else {
    const member = project.userId === userId ? null : await getMember(project.id, userId);
    baseRole = project.userId === userId ? "owner" : member?.role ?? null;
  }
  if (!baseRole) return null;
  // Просрочка оплаты компании ограничивает доступ ко всем её проектам, включая
  // проекты создателя: readonly — только просмотр, billing_only — проект скрыт.
  const mode = await organizationProjectMode(project.id);
  if (mode === "billing_only") return null;
  if (mode === "readonly") return "viewer";
  return baseRole;
}

export function canEditProject(role: ProjectRole | null): boolean {
  return role === "owner" || role === "editor";
}

export function canManageProject(role: ProjectRole | null): boolean {
  return role === "owner";
}

/**
 * Не-GET запросы считаются изменяющими, кроме «читающих» POST-действий превью:
 * тикет и touch нужны наблюдателю для просмотра работающего превью, но ничего
 * не меняют в проекте.
 */
export function requestNeedsWrite(method: string, path: string): boolean {
  const upper = method.toUpperCase();
  if (upper === "GET" || upper === "HEAD" || upper === "OPTIONS") return false;
  const cleanPath = path.split("?")[0] ?? path;
  if (upper === "POST" && /\/preview\/(ticket|touch)\/?$/.test(cleanPath)) return false;
  return true;
}

export function actionForMethod(method: string, path: string): ProjectAccessAction {
  return requestNeedsWrite(method, path) ? "edit" : "read";
}

export function roleSatisfies(role: ProjectRole | null, action: ProjectAccessAction): role is ProjectRole {
  if (!role) return false;
  if (action === "read") return true;
  if (action === "edit") return role === "owner" || role === "editor";
  return role === "owner";
}

export function accessRefusal(role: ProjectRole | null, action: ProjectAccessAction): { status: 403; error: string; code: string } | null {
  if (roleSatisfies(role, action)) return null;
  if (action === "owner") {
    return {
      status: 403,
      error: "Это действие доступно только владельцу проекта.",
      code: role ? "OWNER_ONLY" : "FORBIDDEN",
    };
  }
  return {
    status: 403,
    error: "У вас роль «Наблюдатель»: проект доступен только для чтения.",
    code: "VIEWER_READ_ONLY",
  };
}
