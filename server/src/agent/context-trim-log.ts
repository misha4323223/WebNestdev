import type { ContextBudgetReport } from "./context-budget.js";

/**
 * One line that makes the trimming decision observable.
 *
 * The log already said how much was compacted and dropped, but not what arrived: after a trim the
 * size is below both limits by construction, so the numbers alone cannot tell whether the token
 * budget or the message cap cut the history. That question decides whether raising `maxMessages`
 * or lowering `charsPerToken` would help at all, and without the "before" size it is guesswork —
 * which is exactly how we argued about it.
 */
export function contextTrimLogLine(step: number, report: ContextBudgetReport): string {
  const ratio = report.charsPerToken > 0 ? report.charsPerToken : 1;
  const beforeTokens = Math.ceil(report.beforeChars / ratio);
  const exceeded = [report.overTokens ? "токены" : "", report.overCount ? "счёт" : ""].filter(Boolean).join("+");
  const cuts = [report.compacted ? "сжато " + report.compacted : "", report.dropped ? "выброшено " + report.dropped : ""]
    .filter(Boolean)
    .join(", ");
  return "шаг " + step +
    ": пришло " + report.beforeMessages + " сообщений/" + report.beforeChars + " знаков (≈" + beforeTokens + " ток.)" +
    ", предел " + report.budgetTokens + " ток./" + report.maxMessages + " сообщений" +
    (exceeded ? "; превышено: " + exceeded : "; в пределах") +
    "; после — " + report.messages + " сообщений/" + report.estimatedTokens + " ток." +
    (cuts ? "; " + cuts : "");
}
