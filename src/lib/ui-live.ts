import type { UiBlock } from "./ui-blocks";

/** Blocks of one live `ui.render` call, kept separate so a repeated event is idempotent. */
export type LiveUiCall = { callId: string; blocks: UiBlock[] };

/**
 * Add or replace one call's blocks. The order of calls is preserved: a later
 * `ui.render` extends the answer instead of replacing the previous interface.
 */
export function upsertLiveUiCall(current: LiveUiCall[], callId: string, blocks: UiBlock[]): LiveUiCall[] {
  if (!blocks.length) return current;
  const index = current.findIndex(call => call.callId === callId);
  if (index < 0) return [...current, { callId, blocks }];
  if (current[index].blocks === blocks) return current;
  const next = current.slice();
  next[index] = { callId, blocks };
  return next;
}

/** A failed `ui.render` removes only its own blocks, not earlier successful calls. */
export function removeLiveUiCall(current: LiveUiCall[], callId: string): LiveUiCall[] {
  return current.some(call => call.callId === callId)
    ? current.filter(call => call.callId !== callId)
    : current;
}

/**
 * Подпись блока без служебного `id`: у схемы он необязателен, и повторённая карточка
 * отличается от первой только им.
 */
function blockSignature(block: UiBlock): string {
  // `undefined` JSON отбрасывает, поэтому поле `id` в подписи не участвует.
  return JSON.stringify({ ...block, id: undefined });
}

/**
 * Блоки для показа: без повторов и с одним списком выбора.
 *
 * Модель возвращается к тому же экрану следующим вызовом и рисует его ещё раз, а две
 * кликабельные карточки в одном ответе читаются как два разных вопроса. Поэтому одинаковые
 * блоки остаются в одном экземпляре, а из нескольких `choice` виден последний: предыдущий
 * предлагал выбор на шаге, который уже прошёл.
 */
export function dedupeUiBlocks(blocks: UiBlock[]): UiBlock[] {
  const kept: UiBlock[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    const signature = blockSignature(block);
    if (seen.has(signature)) continue;
    seen.add(signature);
    kept.push(block);
  }
  let lastChoice = -1;
  kept.forEach((block, index) => { if (block.type === "choice") lastChoice = index; });
  return lastChoice < 0 ? kept : kept.filter((block, index) => block.type !== "choice" || index === lastChoice);
}

/** Flatten calls in arrival order for the live renderer. */
export function flattenLiveUi(current: LiveUiCall[]): UiBlock[] {
  return dedupeUiBlocks(current.flatMap(call => call.blocks));
}
