/**
 * Structural clipping of a JSON tool result.
 *
 * `boundToolOutput` used to cut the serialized text at 60 %/40 % of its limit, which for a JSON
 * answer meant cutting inside a string: the model received `{"ok":true,"stdout":"…` with an
 * unterminated quote, could not parse it, and spent a step re-running the tool it had just called.
 * The information the tool returned is structured, so the cut keeps the structure: every key still
 * exists, long strings keep their head and the tail where errors live, long arrays keep their first
 * entries plus a note about the rest.
 *
 * The result is always valid JSON and always within the limit, or `undefined` when no structure fits
 * (a plain string, or an object so wide that even empty keys overflow) — then the caller falls back
 * to the old head/tail cut.
 */

/** Глубже этого уровня структура не показывается: там обычно рекурсивные дампы, а не данные. */
const MAX_DEPTH = 12;

function cutMarker(cut: number) {
  return "…[сокращено " + cut + " символов]…";
}

function tidy(value: unknown, stringCap: number, arrayCap: number, depth: number): unknown {
  if (typeof value === "string") {
    if (value.length <= stringCap) return value;
    const head = Math.floor(stringCap * 0.7);
    const tail = Math.floor(stringCap * 0.2);
    return value.slice(0, head) + cutMarker(value.length - head - tail) + (tail ? value.slice(-tail) : "");
  }
  if (Array.isArray(value)) {
    const kept = value.slice(0, arrayCap).map(item => tidy(item, stringCap, arrayCap, depth + 1));
    if (value.length > arrayCap) kept.push({ _note: "ещё " + (value.length - arrayCap) + " элементов не показаны" });
    return kept;
  }
  if (value && typeof value === "object") {
    if (depth >= MAX_DEPTH) return "…[вложенность глубже " + MAX_DEPTH + " уровней не показана]…";
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = tidy(item, stringCap, arrayCap, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * The same value as compact JSON, or `undefined` when it cannot be made to fit without losing the
 * shape. Сжатие идёт от мягкого к жёсткому: сначала режутся только длинные строки, и лишь если
 * ответ всё ещё велик — массивы и строки укорачиваются дальше.
 */
export function shrinkJson(value: unknown, limit: number): string | undefined {
  let text: string;
  try {
    text = JSON.stringify(value ?? null) ?? "";
  } catch {
    return undefined;
  }
  // Строка или число: структуры нет, обрезать по ключам нечего.
  if (!text.startsWith("{") && !text.startsWith("[")) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  let stringCap = Math.max(200, Math.floor(limit * 0.9));
  let arrayCap = 50;
  for (let round = 0; round < 8; round++) {
    let shrunk: string;
    try {
      shrunk = JSON.stringify(tidy(parsed, stringCap, arrayCap, 0)) ?? "";
    } catch {
      return undefined;
    }
    if (shrunk.length <= limit) return shrunk;
    stringCap = Math.max(40, Math.floor(stringCap * 0.6));
    arrayCap = Math.max(1, Math.floor(arrayCap / 2));
  }
  return undefined;
}
