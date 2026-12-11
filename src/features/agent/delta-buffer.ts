/**
 * Поток ответа приходит мелкими кусками — иногда по одной букве. Применять каждый кусок сразу
 * значит перерисовывать всю переписку десятки раз в секунду: переписка и поле ввода делят один
 * поток, и набор текста в это время «дёргается».
 *
 * Буфер копит куски в памяти и отдаёт их в состояние не чаще одного раза за кадр. Соседние
 * куски одного и того же вида склеиваются в один: для сообщения — в общий текст, для размышления —
 * в текст одного блока. Порядок кусков не меняется, поэтому переписка выглядит так же, как при
 * применении каждого куска по отдельности.
 */

/** Сколько ждать перед тем, как отдать накопленное в состояние. Один кадр при 60 Гц. */
export const DELTA_FLUSH_MS = 16;

export type PendingDelta =
  | { kind: "message"; delta: string }
  | {
    kind: "reasoning";
    delta: string;
    /** Блок размышления, к которому относится кусок: соседние блоки не склеиваются. */
    blockId?: string;
    step?: number;
    label?: string;
    repeats?: number;
    runId?: string;
  };

/**
 * Добавляет кусок в очередь. Возвращает новый массив и не меняет прежний: очередь живёт в ref,
 * и её не должен случайно изменить никто другой.
 */
export function appendDelta(queue: PendingDelta[], next: PendingDelta): PendingDelta[] {
  const last = queue.at(-1);
  if (!last) return [next];
  if (last.kind !== next.kind) return [...queue, next];

  if (last.kind === "message" && next.kind === "message") {
    return [...queue.slice(0, -1), { kind: "message", delta: last.delta + next.delta }];
  }

  if (last.kind === "reasoning" && next.kind === "reasoning" && last.blockId === next.blockId && last.step === next.step) {
    return [...queue.slice(0, -1), {
      ...last,
      delta: last.delta + next.delta,
      ...(next.label !== undefined ? { label: next.label } : {}),
      ...(next.repeats !== undefined ? { repeats: next.repeats } : {}),
      ...(next.runId ? { runId: next.runId } : {}),
    }];
  }

  return [...queue, next];
}
