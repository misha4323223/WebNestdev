import type { ReasoningEffort } from "../types.js";

/**
 * Уровни рассуждения, которые реально понимает модель.
 *
 * DeepSeek знает `low`, `high` и `max`. Наш общий `medium` он молча превращает в `high`, поэтому
 * отправлять `medium` бессмысленно: модель всё равно думает на `high`, а по логам кажется, что
 * экономили. Здесь значение переводится один раз, на границе сети, и фактический уровень
 * попадает в лог. Остальные модели получают ровно то, что просят.
 */
export type WireReasoningEffort = ReasoningEffort | "max";

const DEEPSEEK_FAMILY = /deepseek/i;

export function isDeepSeekFamily(model: string) {
  return DEEPSEEK_FAMILY.test(model.trim());
}

/** Что уйдёт в API. `medium` у DeepSeek — это `high`, третьего значения у него нет. */
export function wireReasoningEffort(effort: ReasoningEffort, model: string): WireReasoningEffort {
  if (!isDeepSeekFamily(model)) return effort;
  return effort === "medium" ? "high" : effort;
}

/**
 * Строка лога только при смене значения для пары «адрес + модель»: иначе каждый шаг писал бы
 * одно и то же и утопил бы `[cache]` и `[context]` в шуме.
 */
const lastLogged = new Map<string, string>();

export function reasoningLevelLogLine(
  baseUrl: string,
  model: string,
  requested: ReasoningEffort,
  sent: WireReasoningEffort,
): string | null {
  const key = baseUrl.trim().replace(/\/+$/, "") + "|" + model.trim();
  const text = requested === sent
    ? "[reasoning] " + model + ": " + sent
    : "[reasoning] " + model + ": " + requested + " → " + sent + " (у DeepSeek нет medium)";
  if (lastLogged.get(key) === text) return null;
  lastLogged.set(key, text);
  return text;
}

/** Тестам нужна чистая память: строка не должна зависеть от прошлого прогона. */
export function resetReasoningLevelLog() {
  lastLogged.clear();
}
