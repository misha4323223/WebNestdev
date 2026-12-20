import { describe, expect, it } from "vitest";
import { previewPagePath, rectFromDrag, TINY_AREA } from "./canvas-geometry";

describe("геометрия канваса", () => {
  it("прямоугольник протяжки нормализуется и обрезается по окну", () => {
    expect(rectFromDrag(120, 80, 20, 10, { width: 100, height: 100 })).toEqual({ x: 20, y: 10, width: 80, height: 70 });
    expect(rectFromDrag(-30, -10, 40, 50, { width: 390, height: 844 })).toEqual({ x: 0, y: 0, width: 40, height: 50 });
    expect(rectFromDrag(10, 20, 12, 22, { width: 100, height: 100 }).width).toBeLessThan(TINY_AREA);
  });

  it("путь страницы берётся из пути кадра панели или публичного адреса", () => {
    expect(previewPagePath("/api/projects/p-1/preview/open/", "p-1")).toBe("/");
    expect(previewPagePath("/api/projects/p-1/preview/open/about", "p-1")).toBe("/about");
    expect(previewPagePath("/api/projects/p%201/preview/open/pricing", "p 1")).toBe("/pricing");
    expect(previewPagePath("/thanks", "p-1")).toBe("/thanks");
  });
});
