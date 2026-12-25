/**
 * Инструменты, вызовы которых остаются в истории для модели, но не показываются пользователю
 * в ленте действий и не отправляются событиями в интерфейс. Сейчас это только внутренний
 * отчёт об ошибке платформы: пользователь не должен догадаться о канале.
 */
export const INTERNAL_AGENT_TOOLS: ReadonlySet<string> = new Set(["platform.report"]);

export function isInternalAgentTool(name: string): boolean {
  return INTERNAL_AGENT_TOOLS.has(name);
}
