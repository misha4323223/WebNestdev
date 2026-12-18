import { useLayoutEffect, type RefObject } from "react";

/**
 * Высота продолжения правого рукава под плитой: расстояние от низа `.home-deck`
 * до низа `.home-main`. Значение пишется в CSS-переменную `--home-wall-tail`.
 */
export function useWallTail(mainRef: RefObject<HTMLElement | null>, anchorRef: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const main = mainRef.current;
    const anchor = anchorRef.current;
    if (!main || !anchor) return;

    const update = () => {
      const gap = Math.max(0, Math.round(main.getBoundingClientRect().bottom - anchor.getBoundingClientRect().bottom));
      main.style.setProperty("--home-wall-tail", gap + "px");
    };
    update();

    const resize = new ResizeObserver(update);
    resize.observe(main);
    resize.observe(anchor);
    const mutation = new MutationObserver(update);
    mutation.observe(main, { childList: true, subtree: true });
    window.addEventListener("resize", update);
    return () => {
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [mainRef, anchorRef]);
}
