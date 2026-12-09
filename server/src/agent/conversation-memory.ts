import { CHAPTER_LIMITS, emptyChapters } from "./history-chapters.js";
import type { ChapterStore } from "./history-chapters.js";

/**
 * Память разговора между запусками.
 *
 * Главы (`history-chapters.ts`) собираются из оригиналов выброшенной истории и живут в рабочей
 * памяти запуска. Без сохранения каждый новый запуск начинал с пустых глав и заново сворачивал
 * всю историю в те же ~2,4 тыс. знаков — при том, что в хранилище лежит 1 943 сообщения.
 *
 * Здесь только форма: строгий разбор (неизвестное поле или не массив — «памяти нет», а не
 * падение запуска), ограничение квот и сериализация. Слияние со свежим срезом делает
 * `mergeChapters`, а не этот модуль: у него уже есть правило «первая просьба остаётся всегда».
 */

/** Верхняя граница одной записи: длиннее в главе не бывает, а мусор в базе — бывает. */
const MAX_ENTRY_CHARS = 2000;

function lines(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item.trim().slice(0, MAX_ENTRY_CHARS);
    if (text && !result.includes(text)) result.push(text);
  }
  return result.slice(-limit);
}

/**
 * Разбор сохранённой памяти. Пустая строка, битый JSON и чужая форма дают `undefined`: это
 * «памяти ещё нет», а не ошибка запуска.
 */
export function parseConversationMemory(raw: string | null | undefined): ChapterStore | undefined {
  const text = (raw ?? "").trim();
  if (!text) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const store = emptyChapters();
  const requests = lines(record.requests, CHAPTER_LIMITS.requests);
  const answers = lines(record.answers, CHAPTER_LIMITS.answers);
  const actions = lines(record.actions, CHAPTER_LIMITS.actions);
  const tools = lines(record.tools, CHAPTER_LIMITS.tools);
  // Порядок «новейшие в конце» сохраняет `lines`: главы рендерятся как хронология.
  return {
    ...store,
    requests,
    answers,
    actions,
    tools,
  };
}

/** Сериализация для `conversations.memory_json`; пустая память не пишется вовсе. */
export function serializeConversationMemory(store: ChapterStore | undefined): string {
  if (!store) return "";
  const parsed = parseConversationMemory(JSON.stringify(store));
  if (!parsed) return "";
  if (!parsed.requests.length && !parsed.answers.length && !parsed.actions.length && !parsed.tools.length) return "";
  return JSON.stringify(parsed);
}
