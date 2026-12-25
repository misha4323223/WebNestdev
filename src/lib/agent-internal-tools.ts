/**
 * Зеркало серверного списка `server/src/agent/internal-tools.ts`: такие вызовы не попадают
 * в ленту действий пользователя — ни из истории, ни из live-событий.
 */
export const AGENT_INTERNAL_TOOLS: ReadonlySet<string> = new Set(["platform.report"]);

export function isAgentInternalTool(name: string): boolean {
  return AGENT_INTERNAL_TOOLS.has(name);
}
