import { useEffect, useRef } from "react";
import type { CanvasSelection } from "../../lib/canvas-types";

/** Имена совпадают с серверным мостом (`server/src/preview/canvas-bridge.ts`). */
export const CANVAS_COMMAND = "nest-canvas-command";
export const CANVAS_RESULT = "nest-canvas-selection";

type BridgeMessage = { type?: string; selection?: CanvasSelection | null; cancelled?: boolean };

/**
 * Канвас в кадре с чужого origin (публичный адрес предпросмотра).
 *
 * Читать документ кадра родителю нельзя, поэтому подсветку и выделение делает мост внутри
 * приложения. Команда уходит только в origin кадра, ответ принимается только от того же окна
 * и только с того же origin.
 */
export function useCanvasRemote({
  frame,
  active,
  targetOrigin,
  onSelect,
  onCancel,
}: {
  frame: HTMLIFrameElement | null;
  active: boolean;
  targetOrigin: string;
  onSelect: (selection: CanvasSelection) => void;
  onCancel: () => void;
}) {
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;

  useEffect(() => {
    if (!frame || !targetOrigin) return;
    const frameWindow = frame.contentWindow;
    if (!frameWindow) return;

    const post = (action: "start" | "stop") => {
      try {
        frameWindow.postMessage({ type: CANVAS_COMMAND, action }, targetOrigin);
      } catch {
        // Кадр мог перезагрузиться между рендером и отправкой: команда повторится на load.
      }
    };

    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameWindow) return;
      if (event.origin !== targetOrigin) return;
      const data = event.data as BridgeMessage | null;
      if (!data || data.type !== CANVAS_RESULT) return;
      if (data.cancelled) {
        cancelRef.current();
        return;
      }
      if (data.selection) selectRef.current(data.selection);
    };

    const onLoad = () => {
      if (active) post("start");
    };

    window.addEventListener("message", onMessage);
    frame.addEventListener("load", onLoad);
    if (active) post("start");
    return () => {
      window.removeEventListener("message", onMessage);
      frame.removeEventListener("load", onLoad);
      // Выход из режима — кнопка, Esc или уход из вкладки: мост не должен остаться включённым.
      if (active) post("stop");
    };
  }, [active, frame, targetOrigin]);
}
