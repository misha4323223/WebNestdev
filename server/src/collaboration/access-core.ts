import type { Project } from "../project-store.js";
import { getMember } from "./store.js";

export type ProjectRole = "owner" | "editor" | "viewer";

export type ProjectAccessAction = "read" | "edit" | "owner";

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
  if (project.userId === userId) return "owner";
  const member = await getMember(project.id, userId);
  return member ? member.role : null;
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
