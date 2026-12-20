import { useEffect, useRef } from "react";
import type { CanvasSelection } from "../../lib/canvas-types";
import { areaSelection, elementSelection, pickableElement } from "./canvas-dom";
import { previewPagePath, rectFromDrag, TINY_AREA } from "./canvas-geometry";

const HOVER_CLASS = "__nest-canvas-hover";
const SELECTED_CLASS = "__nest-canvas-selected";
const ACTIVE_CLASS = "__nest-canvas-active";
const STYLE_ID = "__nest-canvas-style";
const OVERLAY_ATTR = "data-nest-canvas";

const CANVAS_CSS =
  "." + HOVER_CLASS + "{outline:2px solid #cfbc9c !important;outline-offset:2px !important}" +
  "." + SELECTED_CLASS + "{outline:2px solid #8fdcb0 !important;outline-offset:2px !important}" +
  "." + ACTIVE_CLASS + ",." + ACTIVE_CLASS + " *{cursor:crosshair !important}";

/**
 * Канвас в кадре того же origin (путь панели в разработке). Документ кадра доступен
 * напрямую, поэтому подсветка, клик и протяжка области делаются здесь; на публичном адресе
 * ту же работу выполняет мост внутри приложения (`useCanvasRemote`).
 *
 * Клик и протяжка перехватываются в фазе перехвата: в режиме редактирования нельзя случайно
 * нажать кнопку или уйти по ссылке. Без активного режима хук не вешает ни одного слушателя.
 */
export function useCanvasDirect({
  frame,
  active,
  projectId,
  onSelect,
  onCancel,
}: {
  frame: HTMLIFrameElement | null;
  active: boolean;
  projectId: string;
  onSelect: (selection: CanvasSelection) => void;
  onCancel: () => void;
}) {
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;

  useEffect(() => {
    if (!active || !frame) return;
    let detach: (() => void) | null = null;

    const bind = () => {
      let loaded: Document | null = null;
      try {
        loaded = frame.contentDocument;
      } catch {
        loaded = null;
      }
      if (!loaded || !loaded.documentElement) return () => undefined;
      const frameDoc: Document = loaded;
      const frameWindow = frameDoc.defaultView;
      if (!frameWindow) return () => undefined;
      const win = frameWindow;
      const root = frameDoc.documentElement;

      const style = frameDoc.createElement("style");
      style.id = STYLE_ID;
      style.textContent = CANVAS_CSS;
      frameDoc.head?.appendChild(style);
      root.classList.add(ACTIVE_CLASS);

      let hovered: Element | null = null;
      let selected: Element | null = null;
      let startX: number | null = null;
      let startY: number | null = null;
      let dragging = false;
      let overlay: HTMLDivElement | null = null;

      const pageInfo = () => ({
        path: previewPagePath(win.location.pathname, projectId),
        search: win.location.search,
        scrollX: Math.round(win.scrollX),
        scrollY: Math.round(win.scrollY),
        width: win.innerWidth,
        height: win.innerHeight,
      });

      function ensureOverlay() {
        if (overlay) return overlay;
        overlay = frameDoc.createElement("div");
        overlay.setAttribute(OVERLAY_ATTR, "overlay");
        overlay.style.cssText =
          "position:fixed;border:2px solid #cfbc9c;background:rgba(207,188,156,.16);pointer-events:none;" +
          "z-index:2147483646;box-sizing:border-box;display:none;left:0;top:0;width:0;height:0";
        (frameDoc.body ?? root).appendChild(overlay);
        return overlay;
      }

      function showOverlay(x1: number, y1: number, x2: number, y2: number) {
        const box = ensureOverlay();
        box.style.left = Math.min(x1, x2) + "px";
        box.style.top = Math.min(y1, y2) + "px";
        box.style.width = Math.abs(x2 - x1) + "px";
        box.style.height = Math.abs(y2 - y1) + "px";
        box.style.display = "block";
      }

      function hideOverlay() {
        if (overlay) overlay.style.display = "none";
      }

      function clearHover() {
        if (hovered) hovered.classList.remove(HOVER_CLASS);
        hovered = null;
      }

      function clearSelected() {
        if (selected) selected.classList.remove(SELECTED_CLASS);
        selected = null;
      }

      function resetDrag() {
        startX = null;
        startY = null;
        dragging = false;
        hideOverlay();
      }

      function selectElement(element: Element) {
        // Описание снимается до служебных классов: иначе они попали бы в HTML и селектор.
        clearHover();
        const picked = elementSelection(element, pageInfo());
        clearSelected();
        selected = element;
        element.classList.add(SELECTED_CLASS);
        selectRef.current(picked);
      }

      function onMove(event: Event) {
        const mouse = event as MouseEvent;
        if (startX !== null && startY !== null) {
          const dx = mouse.clientX - startX;
          const dy = mouse.clientY - startY;
          if (!dragging && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) dragging = true;
          if (dragging) {
            event.preventDefault();
            event.stopPropagation();
            showOverlay(startX, startY, mouse.clientX, mouse.clientY);
          }
          return;
        }
        const element = pickableElement(event.target, frameDoc);
        if (!element || element === hovered) return;
        clearHover();
        hovered = element;
        hovered.classList.add(HOVER_CLASS);
      }

      function onDown(event: Event) {
        const mouse = event as MouseEvent;
        if (mouse.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        startX = mouse.clientX;
        startY = mouse.clientY;
        dragging = false;
        clearHover();
      }

      function onUp(event: Event) {
        const mouse = event as MouseEvent;
        if (startX === null || startY === null) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const sx = startX;
        const sy = startY;
        const ex = mouse.clientX;
        const ey = mouse.clientY;
        resetDrag();
        if (dragging || Math.abs(ex - sx) > 6 || Math.abs(ey - sy) > 6) {
          const rect = rectFromDrag(sx, sy, ex, ey, { width: win.innerWidth, height: win.innerHeight });
          clearSelected();
          clearHover();
          if (rect.width >= TINY_AREA && rect.height >= TINY_AREA) {
            selectRef.current(areaSelection(frameDoc, rect, pageInfo()));
          }
          return;
        }
        const element = pickableElement(event.target, frameDoc) ?? pickableElement(frameDoc.elementFromPoint(ex, ey), frameDoc);
        if (element) selectElement(element);
      }

      function onClick(event: Event) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      }

      function onKey(event: Event) {
        if ((event as KeyboardEvent).key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        resetDrag();
        clearHover();
        clearSelected();
        cancelRef.current();
      }

      frameDoc.addEventListener("mousemove", onMove, true);
      frameDoc.addEventListener("mousedown", onDown, true);
      frameDoc.addEventListener("mouseup", onUp, true);
      frameDoc.addEventListener("click", onClick, true);
      frameDoc.addEventListener("keydown", onKey, true);

      return () => {
        frameDoc.removeEventListener("mousemove", onMove, true);
        frameDoc.removeEventListener("mousedown", onDown, true);
        frameDoc.removeEventListener("mouseup", onUp, true);
        frameDoc.removeEventListener("click", onClick, true);
        frameDoc.removeEventListener("keydown", onKey, true);
        resetDrag();
        clearHover();
        clearSelected();
        root.classList.remove(ACTIVE_CLASS);
        style.remove();
        overlay?.remove();
        overlay = null;
      };
    };

    const attach = () => {
      detach?.();
      detach = bind();
    };

    // Кадр перезагружается после правок агента или смены устройства: подписка переезжает
    // на новый документ вместе с ним.
    frame.addEventListener("load", attach);
    attach();
    return () => {
      frame.removeEventListener("load", attach);
      detach?.();
      detach = null;
    };
  }, [active, frame, projectId]);
}
