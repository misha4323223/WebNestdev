import type { ChatMessage } from "./types";

/**
 * Насколько длинным должен быть текст, чтобы его приняли за итог, а не за рабочую заметку.
 * «Сейчас посмотрю файл» по ходу дела итогом не выглядит и сворачивать его незачем.
 */
export const INTERIM_MIN_CHARS = 240;

/**
 * Служебные строки панели: это тоже реплики ассистента, но не ответ модели. Строка ошибки
 * после готового ответа не делает этот ответ промежуточным.
 */
const SERVICE_PREFIXES = ["Ошибка: ", "История диалога стала очень длинной"];

function isServiceRow(content: string) {
  return SERVICE_PREFIXES.some(prefix => content.startsWith(prefix));
}

/**
 * Ответы, после которых в том же ходе прозвучал ещё один: это промежуточный итог.
 *
 * Запуск продолжается после проверки, обрыва или сокращения контекста, и модель говорит
 * «готово» дважды разными словами. Оба текста остаются в истории — это правда о работе, — но
 * второе «готово» не должно спорить с первым: всё, что сказано до следующего ответа того же
 * хода, помечается промежуточным и по умолчанию свёрнуто.
 *
 * Ход — это всё между двумя сообщениями пользователя. Реплика без текста (только вызов
 * инструмента) ничего не начинает и не заканчивает.
 */
export function interimAnswerIndexes(messages: ChatMessage[]): Set<number> {
  const interim = new Set<number>();
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message.role !== "assistant" || !isAnswer(message.content)) continue;
    let followedByAnswer = false;
    for (let next = index + 1; next < messages.length; next++) {
      const candidate = messages[next];
      if (candidate.role === "user") break;
      if (candidate.role === "assistant" && candidate.content.trim() && !isServiceRow(candidate.content)) {
        followedByAnswer = true;
        break;
      }
    }
    if (followedByAnswer) interim.add(index);
  }
  return interim;
}

function isAnswer(content: string) {
  return content.trim().length >= INTERIM_MIN_CHARS && !isServiceRow(content);
}
