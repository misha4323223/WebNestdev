import type { CanvasSelection } from "../../lib/canvas-types";
import { useCanvasDirect } from "./useCanvasDirect";
import { useCanvasRemote } from "./useCanvasRemote";

/**
 * Один вход для панели и вкладки канваса: свой кадр читается напрямую, публичный — через мост.
 * Оба хука вызываются всегда (правила хуков), но слушатели вешает только нужный.
 */
export function useCanvasSelection({
  frame,
  active,
  crossOrigin,
  targetOrigin,
  projectId,
  onSelect,
  onCancel,
}: {
  frame: HTMLIFrameElement | null;
  active: boolean;
  crossOrigin: boolean;
  targetOrigin: string;
  projectId: string;
  onSelect: (selection: CanvasSelection) => void;
  onCancel: () => void;
}) {
  useCanvasDirect({
    frame,
    active: active && !crossOrigin,
    projectId,
    onSelect,
    onCancel,
  });
  useCanvasRemote({
    frame,
    active: active && crossOrigin,
    targetOrigin,
    onSelect,
    onCancel,
  });
}
