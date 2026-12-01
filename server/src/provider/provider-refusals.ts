/**
 * Что именно провайдер не принял в запросе.
 *
 * Код `BAD_REQUEST` слишком груб для решения: «мы отправили форму, которую этот upstream не
 * понимает» лечится переходом к следующему маршруту и запоминанием, а «в запросе ошибка» —
 * остановкой. Разница видна только в тексте отказа, и она там есть: современные шлюзы кладут
 * причину в `error.metadata.raw` (`invalid name: "fs.grep"`, `Invalid 'tools[0].function.name'`,
 * `image input is not supported`). Раньше мы этот текст не читали и ставили маршрут на паузу
 * 300 секунд, а причину не видел ни оператор, ни пользователь.
 *
 * Разбор намеренно терпимый: провайдеры формулируют по-разному и меняют тексты, поэтому
 * `unknown` — нормальный исход, а не ошибка. Он означает «переходим дальше, но ничего не
 * запоминаем надолго».
 */
export type RefusalShape = "tool-name" | "tools-unsupported" | "images" | "reasoning" | "messages" | "unknown";

/**
 * Порядок проверок важен: сообщение про имя инструмента содержит слово `tools`, а отказ из-за
 * картинок может упоминать `messages` — более узкое совпадение должно проверяться раньше.
 */
const SHAPE_PATTERNS: Array<[RefusalShape, RegExp]> = [
  ["tool-name", /invalid (?:tool |function )?name|function name|tools?\s*\[\s*0\s*\]\s*\.?\s*function\.?name|only a-z, a-z|only a-z, A-Z|matches the pattern/i],
  ["tools-unsupported", /tools? (?:are|is) not supported|does not support (?:tools|function calling)|function calling is not supported|no tool support/i],
  ["images", /image|vision|multimodal|image_url/i],
  ["reasoning", /reasoning|thinking|effort|chain of thought/i],
  ["messages", /too[_ ]?big|too many messages|at most \d+ (?:items|messages)|\bmessages\b.*(?:maximum|limit)/i],
];

/** Вид отказа по тексту. `unknown` — причина не распознана. */
export function refusalShape(detail: string): RefusalShape {
  const text = (detail ?? "").toString();
  if (!text.trim()) return "unknown";
  for (const [shape, pattern] of SHAPE_PATTERNS) if (pattern.test(text)) return shape;
  return "unknown";
}

/** Человеческая подпись вида отказа — для лога и панели, без JSON. */
export function refusalLabel(shape: RefusalShape): string {
  switch (shape) {
    case "tool-name":
      return "имя инструмента недопустимо для этого провайдера";
    case "tools-unsupported":
      return "провайдер не поддерживает инструменты";
    case "images":
      return "провайдер не принимает изображения";
    case "reasoning":
      return "провайдер не принимает запрос рассуждения";
    case "messages":
      return "провайдер ограничил число сообщений";
    default:
      return "причина отказа не распознана";
  }
}
