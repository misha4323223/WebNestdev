import type { CanvasSelection } from "./types.js";

/** Комментарий не обязателен: без него задача всё равно понятна агенту. */
export const DEFAULT_CANVAS_COMMENT = "Исправь выделенное место.";

/**
 * Текст задачи для агента. Собирается на сервере из проверенного выделения, а не приходит
 * готовым из браузера: так в историю чата попадает одинаковая понятная структура.
 */
export function buildCanvasPrompt(input: {
  comment?: string;
  selection: CanvasSelection;
  screenshotPath?: string | null;
}): string {
  const selection = input.selection;
  const comment = (input.comment ?? "").trim() || DEFAULT_CANVAS_COMMENT;
  const page = selection.page;
  const lines: string[] = [];
  lines.push(
    "Задача из канваса предпросмотра: пользователь выделил " +
      (selection.kind === "area" ? "область экрана" : "элемент") +
      " на живой странице.",
  );
  const scroll = page.scrollX || page.scrollY ? " · прокрутка " + page.scrollX + "," + page.scrollY : "";
  lines.push("Страница: " + page.path + page.search + " · окно " + page.width + "×" + page.height + scroll);
  if (selection.kind === "element") {
    if (selection.label) lines.push("Элемент: " + selection.label);
    if (selection.selector) lines.push("Селектор: " + selection.selector);
    if (selection.html) lines.push("HTML: " + selection.html);
    if (selection.styles) lines.push("Сейчас: " + selection.styles);
    lines.push(
      "Место на экране: x=" + selection.rect.x + ", y=" + selection.rect.y +
        ", " + selection.rect.width + "×" + selection.rect.height,
    );
  } else {
    lines.push(
      "Область экрана: x=" + selection.rect.x + ", y=" + selection.rect.y +
        ", " + selection.rect.width + "×" + selection.rect.height + " px",
    );
    if (selection.elements.length) lines.push("Элементы в области: " + selection.elements.join(", "));
    if (selection.text) lines.push("Текст в области: " + selection.text);
  }
  if (input.screenshotPath) {
    lines.push("Скриншот участка: " + input.screenshotPath + " (можно открыть через image.view)");
  }
  lines.push("", "Что сделать: " + comment);
  return lines.join("\n");
}
