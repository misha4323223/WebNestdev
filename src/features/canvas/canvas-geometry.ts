import type { CanvasRect } from "../../lib/canvas-types";

/** Меньше этого протяжка считается случайным движением, а не выделением области. */
export const TINY_AREA = 8;

/** Прямоугольник протяжки в координатах окна, обрезанный по видимой области. */
export function rectFromDrag(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  bounds?: { width: number; height: number },
): CanvasRect {
  const minX = Math.min(x1, x2);
  const minY = Math.min(y1, y2);
  const maxX = Math.max(x1, x2);
  const maxY = Math.max(y1, y2);
  const width = bounds?.width ?? Number.POSITIVE_INFINITY;
  const height = bounds?.height ?? Number.POSITIVE_INFINITY;
  const left = Math.max(0, Math.min(width, minX));
  const top = Math.max(0, Math.min(height, minY));
  const right = Math.max(0, Math.min(width, maxX));
  const bottom = Math.max(0, Math.min(height, maxY));
  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.max(0, Math.round(right - left)),
    height: Math.max(0, Math.round(bottom - top)),
  };
}

/**
 * Путь страницы приложения из адреса кадра. В панели кадр живёт под
 * `/api/projects/<id>/preview/open/...`; на публичном адресе приложение стоит в корне, и
 * путь уже совпадает с путём страницы.
 */
export function previewPagePath(pathname: string, projectId: string) {
  const base = "/api/projects/" + encodeURIComponent(projectId) + "/preview/open";
  if (pathname === base || pathname === base + "/") return "/";
  if (pathname.startsWith(base + "/")) return pathname.slice(base.length);
  return pathname || "/";
}
