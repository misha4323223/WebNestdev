import { useEffect, useRef, useState } from "react";

/** Итог работы интерактивного блока: строка, в которую он сворачивается после ответа. */
export type UiOutcome = { kind: "chosen" | "sent"; summary: string };

/**
 * Общее состояние отправки для выбора, чек-листа, формы и быстрых команд.
 *
 * После нажатия блок заперт, а выбранный элемент показывает пульс. Когда агент
 * ответил (`busy` успел стать true и вернулся в false), блок заменяется короткой
 * строкой «Выбрано: …» или «Отправлено: …», чтобы история не разрасталась.
 */
export function useUiBlockInteraction(busy?: boolean) {
  const [waiting, setWaiting] = useState(false);
  const [outcome, setOutcome] = useState<UiOutcome | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const pendingOutcome = useRef<UiOutcome | null>(null);
  const sawBusy = useRef(false);

  useEffect(() => {
    if (!waiting) return;
    if (busy) {
      sawBusy.current = true;
      return;
    }
    if (!sawBusy.current) return;
    setWaiting(false);
    setOutcome(pendingOutcome.current);
    setActiveKey(null);
  }, [busy, waiting]);

  const send = (prompt: string, active: string, result: UiOutcome, onAction: (prompt: string) => void) => {
    if (busy || waiting || outcome) return;
    pendingOutcome.current = result;
    sawBusy.current = false;
    setActiveKey(active);
    setWaiting(true);
    onAction(prompt);
  };

  return {
    outcome,
    waiting,
    activeKey,
    locked: Boolean(busy) || waiting || outcome !== null,
    send,
  };
}
