/**
 * Служебные папки рабочей области, которые не показываются в панели «Файлы» и недоступны
 * через её маршруты. `.git` хранит историю, `.webnestdev` — снимки и служебные файлы
 * платформы. Остальные скрытые файлы (`.env.example`, `.gitignore`) — обычные исходники.
 */
export const INTERNAL_WORKSPACE_DIRS: ReadonlySet<string> = new Set([".git", ".webnestdev"]);

export function isInternalWorkspaceName(name: string): boolean {
  return INTERNAL_WORKSPACE_DIRS.has(name);
}

/** Имя служебной папки в пути (в том числе вложенном) или null. */
export function internalWorkspaceDir(value: string): string | null {
  return value.replaceAll("\\", "/").split("/").find(part => INTERNAL_WORKSPACE_DIRS.has(part)) ?? null;
}
