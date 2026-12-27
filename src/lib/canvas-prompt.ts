/**
 * Короткий текст задачи из канваса для человека.
 *
 * Сервер складывает в задачу селектор, координаты, HTML и путь к снимку — это нужно модели,
 * но не переписке. Формат узнаётся по началу текста и строке «Что сделать:»; служебная часть
 * остаётся в сообщении для агента и на экран не попадает.
 */
const CANVAS_PROMPT_PREFIX = "Задача из канваса предпросмотра:";
export const CANVAS_DEFAULT_COMMENT = "Исправь выделенное место.";
const canvasPromptPattern = /^Задача из канваса предпросмотра:[\s\S]*?Что сделать:\s*([\s\S]*)$/;

/**
 * Просьба человека из задачи канваса. `null` — это не задача канваса.
 * У обрезанного текста без строки «Что сделать:» возвращается просьба по умолчанию, чтобы
 * служебное начало не показалось в списке чатов и в подсказках.
 */
export function canvasTaskComment(raw: string): string | null {
  const text = raw.trim();
  if (!text.startsWith(CANVAS_PROMPT_PREFIX)) return null;
  const match = canvasPromptPattern.exec(text);
  return (match?.[1] ?? "").trim() || CANVAS_DEFAULT_COMMENT;
}
