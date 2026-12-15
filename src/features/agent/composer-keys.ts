/**
 * Что делает Enter в поле ввода чата.
 *
 * На десктопе Enter отправляет, Shift+Enter переносит строку. На телефоне Shift нет: клавиатура
 * показывает одну стрелку Enter, и раньше она отправляла — перенести строку было нечем. Поэтому на
 * сенсорном экране Enter переносит строку, а отправка остаётся за кнопкой.
 */
export type ComposerKeyAction = "send" | "newline" | null;

/** Сенсорный ввод: у такого указателя нет Shift. Значение считается один раз за жизнь страницы. */
let coarsePointer: boolean | null = null;

export function isCoarsePointer(): boolean {
  if (coarsePointer === null) {
    coarsePointer = typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(pointer: coarse)").matches;
  }
  return coarsePointer;
}

/** Только для тестов: сбрасывает запомненный ответ о сенсорном экране. */
export function resetPointerCache(): void {
  coarsePointer = null;
}

export function composerKeyAction(
  event: { key: string; shiftKey?: boolean; isComposing?: boolean },
  touch: boolean,
): ComposerKeyAction {
  if (event.key !== "Enter") return null;
  // Во время ввода через подсказки клавиатуры Enter выбирает слово, а не отправляет.
  if (event.isComposing) return null;
  // Shift+Enter на сенсорной клавиатуре с док-станцией должен вести себя как на десктопе.
  if (event.shiftKey) return "newline";
  return touch ? "newline" : "send";
}
