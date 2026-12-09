import type { ChatMessage } from "../types.js";

/**
 * Окно истории, которое получает запуск.
 *
 * Разговор читался целиком: 1 943 сообщения и 4,9 млн знаков на каждый запуск, после чего
 * `trimMessagesToBudget` оставлял 24 последних сообщения и заметку. Платить за чтение всей
 * истории незачем: окно ограничено, а факты, которые из него вышли, держит память разговора
 * (`conversation-memory.ts`).
 *
 * Границы окна:
 * - начало — первая реплика пользователя внутри окна, а не произвольный индекс: окно не должно
 *   открываться результатом инструмента, чей вызов остался за окном (такой результат потом
 *   выбросит `storedHistory` — это потеря, а не ошибка); искать её нужно только вперёд, иначе
 *   окно разрослось бы до всего разговора, где есть хоть одна просьба;
 * - если реплики пользователя в окне нет, начало сдвигается вперёд, чтобы не начинать с `tool`;
 * - последние сообщения сохраняются всегда: текущий шаг важнее старых.
 */
export function windowHistory(
  messages: ChatMessage[],
  limit: number,
): { messages: ChatMessage[]; dropped: number } {
  const size = Math.floor(limit);
  if (!Number.isFinite(size) || size <= 0 || messages.length <= size) {
    return { messages, dropped: 0 };
  }
  let start = messages.length - size;
  for (let index = start; index < messages.length; index++) {
    if (messages[index]?.role === "user") {
      start = index;
      break;
    }
  }
  // Реплики пользователя в окне нет (бывает у истории, начатой служебными сообщениями):
  // тогда окно просто не начинается с результата инструмента.
  while (start < messages.length && messages[start]?.role === "tool") start++;
  const window = messages.slice(start);
  return { messages: window, dropped: messages.length - window.length };
}

/** Размер окна из окружения: 400 — примерно четыре прошлых запуска по сотне сообщений. */
export function historyWindowSize(value = process.env.AGENT_HISTORY_LOAD_MESSAGES): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 20) return 400;
  return Math.min(5_000, Math.floor(parsed));
}
