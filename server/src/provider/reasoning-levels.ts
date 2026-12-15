import type { ReasoningLevel } from "../types.js";

/**
 * Уровни рассуждения, которые реально понимает модель.
 *
 * DeepSeek знает `low`, `high` и `max`. Наш общий `medium` он молча превращает в `high`, поэтому
 * отправлять `medium` бессмысленно: модель всё равно думает на `high`, а по логам кажется, что
 * экономили. `max` приходит не от пользователя, а от автоматики, и тоже только для DeepSeek:
 * остальные модели получают `high`. Здесь значение переводится один раз, на границе сети, и
 * фактический уровень попадает в лог.
 */
export type WireReasoningEffort = ReasoningLevel;

const DEEPSEEK_FAMILY = /deepseek/i;

export function isDeepSeekFamily(model: string) {
  return DEEPSEEK_FAMILY.test(model.trim());
}

/**
 * Что уйдёт в API. `medium` у DeepSeek — это `high`, третьего значения у него нет; `max` у
 * остальных моделей — это `high`, потому что такого уровня они не знают.
 */
export function wireReasoningEffort(effort: ReasoningLevel, model: string): WireReasoningEffort {
  if (isDeepSeekFamily(model)) return effort === "medium" ? "high" : effort;
  return effort === "max" ? "high" : effort;
}

/**
 * Строка лога только при смене значения для пары «адрес + модель»: иначе каждый шаг писал бы
 * одно и то же и утопил бы `[cache]` и `[context]` в шуме.
 */
const lastLogged = new Map<string, string>();

export function reasoningLevelLogLine(
  baseUrl: string,
  model: string,
  requested: ReasoningLevel,
  sent: WireReasoningEffort,
): string | null {
  const key = baseUrl.trim().replace(/\/+$/, "") + "|" + model.trim();
  const note = requested === sent
    ? ""
    : requested === "max"
      ? " (модель не принимает max)"
      : " (у DeepSeek нет medium)";
  const text = "[reasoning] " + model + ": " + requested + (requested === sent ? "" : " → " + sent) + note;
  if (lastLogged.get(key) === text) return null;
  lastLogged.set(key, text);
  return text;
}

/** Тестам нужна чистая память: строка не должна зависеть от прошлого прогона. */
export function resetReasoningLevelLog() {
  lastLogged.clear();
}
