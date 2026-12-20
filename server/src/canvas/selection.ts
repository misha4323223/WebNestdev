import { z } from "zod";
import { previewCheckPath } from "../preview/owner-access.js";
import type { CanvasRect, CanvasSelection } from "./types.js";

/**
 * Проверка и нормализация выделения из браузера.
 *
 * Клиент присылает то, что видел в кадре, а сервер не доверяет ни размерам, ни пути: всё
 * обрезается по пределам, координаты приводятся к окну страницы, а путь проверяется тем же
 * правилом, что и путь серверной проверки предпросмотра (без абсолютных URL).
 */

const coordinate = z.number().min(-1_000_000).max(1_000_000);

const rectSchema = z.object({
  x: coordinate,
  y: coordinate,
  width: z.number().min(0).max(100_000),
  height: z.number().min(0).max(100_000),
});

const pageSchema = z.object({
  path: z.string().max(2000),
  search: z.string().max(2000).optional().default(""),
  scrollX: z.number().min(0).max(1_000_000).optional().default(0),
  scrollY: z.number().min(0).max(1_000_000).optional().default(0),
  width: z.number().min(200).max(6000),
  height: z.number().min(200).max(6000),
});

export const canvasSelectionSchema = z.object({
  kind: z.enum(["element", "area"]),
  label: z.string().max(400).optional().default(""),
  selector: z.string().max(2000).optional().default(""),
  text: z.string().max(2000).optional().default(""),
  html: z.string().max(6000).optional().default(""),
  styles: z.string().max(3000).optional().default(""),
  rect: rectSchema,
  page: pageSchema,
  elements: z.array(z.string().max(2000)).max(20).optional().default([]),
});

export type CanvasSelectionInput = z.infer<typeof canvasSelectionSchema>;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function cleanLine(value: string, max: number): string {
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

/** Путь страницы приложения: только относительный, без схемы, якоря и строки запроса. */
export function sanitizeCanvasPath(value: string): { path: string; search: string } {
  let safe = "/";
  try {
    safe = previewCheckPath(value);
  } catch {
    safe = "/";
  }
  const withoutHash = safe.split("#")[0] ?? "/";
  const queryAt = withoutHash.indexOf("?");
  const path = (queryAt === -1 ? withoutHash : withoutHash.slice(0, queryAt)) || "/";
  const fromPath = queryAt === -1 ? "" : withoutHash.slice(queryAt);
  return { path: path.slice(0, 2000), search: fromPath.slice(0, 2000) };
}

export function normalizeCanvasSelection(input: CanvasSelectionInput): CanvasSelection {
  const width = Math.round(clamp(input.page.width, 200, 6000));
  const height = Math.round(clamp(input.page.height, 200, 6000));
  const x = Math.round(clamp(input.rect.x, 0, width));
  const y = Math.round(clamp(input.rect.y, 0, height));
  const rect: CanvasRect = {
    x,
    y,
    width: Math.round(clamp(input.rect.width, 0, width - x)),
    height: Math.round(clamp(input.rect.height, 0, height - y)),
  };
  const { path, search: fromPath } = sanitizeCanvasPath(input.page.path);
  const rawSearch = cleanLine(input.page.search ?? "", 2000);
  const search = rawSearch ? (rawSearch.startsWith("?") ? rawSearch : "?" + rawSearch) : fromPath;
  const elements = [...new Set(input.elements.map(item => cleanLine(item, 2000)).filter(Boolean))].slice(0, 12);
  return {
    kind: input.kind,
    label: cleanLine(input.label, 400),
    selector: cleanLine(input.selector, 2000),
    text: cleanLine(input.text, 2000),
    html: input.html.replace(/\s+/g, " ").trim().slice(0, 6000),
    styles: cleanLine(input.styles, 3000),
    rect,
    page: {
      path,
      search: search.slice(0, 2000),
      scrollX: Math.round(clamp(input.page.scrollX ?? 0, 0, 1_000_000)),
      scrollY: Math.round(clamp(input.page.scrollY ?? 0, 0, 1_000_000)),
      width,
      height,
    },
    elements,
  };
}
