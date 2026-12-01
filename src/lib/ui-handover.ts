import type { ChatMessage } from "./types";
import type { UiBlock } from "./ui-blocks";
import { dedupeUiBlocks } from "./ui-live";

/**
 * Карточки запуска принадлежат его ответу.
 *
 * Пока запуск идёт, `ui.render` рисуется отдельным живым рядом: ещё неизвестно, каким ходом
 * запуск закончится. На `run.completed` их место — под текстом готового ответа, иначе
 * отработанные карточки висят отдельной строкой внизу чата до следующего сообщения.
 *
 * Сохранённая история этот шаг не повторяет: после перезагрузки блоки приходят из аргументов
 * `ui.render` (`ui-history.ts`), а не из поля сообщения.
 */
export function handOverUiBlocks(messages: ChatMessage[], blocks: UiBlock[]): ChatMessage[] {
  if (!blocks.length) return messages;
  let owner = -1;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role === "assistant") { owner = index; break; }
  }
  // Ответа нет — карточкам некуда переехать, и живой ряд остаётся единственным их местом.
  if (owner < 0) return messages;
  const next = messages.slice();
  next[owner] = { ...messages[owner], uiBlocks: dedupeUiBlocks([...(messages[owner].uiBlocks ?? []), ...blocks]) };
  return next;
}
