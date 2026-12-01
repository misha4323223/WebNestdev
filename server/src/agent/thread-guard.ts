import type { ChatMessage } from "../types.js";

/**
 * Страж нити перед отправкой.
 *
 * Всё, что делает контекст компактным, может потерять самое важное — саму задачу. Обрезка
 * защищает системные сообщения и свежие шаги, но полагаться на это в одном месте нельзя: любая
 * будущая правка окна способна выкинуть цель запуска, и модель начнёт отвечать на последнюю
 * реплику в пустоте, а пользователь увидит, что агент «забыл» задачу.
 *
 * Страж не пересказывает и ничего не придумывает. Он проверяет одно: дословная цель запуска
 * присутствует в том, что уходит провайдеру. Если её нет — добавляет короткую заметку с целью
 * в конец промпта, где обновление не ломает кэш-префикс.
 */

export const THREAD_NOTICE_PREFIX = "[НИТЬ ЗАДАЧИ]";
/** Сколько символов цели проверяем: этого хватает, чтобы отличить её от случайного совпадения. */
const OBJECTIVE_MATCH_CHARS = 120;

function normalize(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

/** Есть ли цель в промпте дословно (с точностью до пробелов). */
export function objectivePresent(objective: string, messages: ChatMessage[]): boolean {
  const needle = normalize(objective).slice(0, OBJECTIVE_MATCH_CHARS);
  if (!needle) return true;
  return messages.some(message => normalize(message.content).includes(needle));
}

/**
 * Заметка, если нить потеряна; `null`, если всё на месте. Текст детерминирован — при повторной
 * проверке на следующем шаге он не меняется, поэтому лишнего кэш-сброса не будет.
 */
export function threadGuardNotice(objective: string, messages: ChatMessage[]): string | null {
  const goal = normalize(objective);
  if (!goal || objectivePresent(objective, messages)) return null;
  return THREAD_NOTICE_PREFIX + " Цель запуска: «" + goal.slice(0, 600) + "». " +
    "Держись её: не начинай задачу заново и не отвечай только на последнюю реплику, " +
    "если она была продолжением этой цели.";
}
