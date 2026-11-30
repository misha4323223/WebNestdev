/**
 * Подсказка к `fs.edit`, когда `oldText` не найден.
 *
 * Типичная причина промаха — не «модель не читала файл», а отступы: она помнит строку, но
 * воспроизводит её с другим сдвигом или с другими пробелами. Ответ «прочитай файл заново»
 * заставляет платить шагом за то, что рантайм знает сам: похожий фрагмент лежит в файле, который
 * уже прочитан при выполнении вызова.
 *
 * Здесь нет модели и эвристик «по смыслу»: сравнение построчное и нормализованное по пробелам,
 * поэтому подсказка — факт из файла с номерами строк, а не догадка.
 */

const MAX_FRAGMENT_LINES = 40;
const MAX_SCAN_LINES = 20_000;
const MAX_SNIPPET_CHARS = 1_200;
const MIN_SCORE = 0.5;

export type NearestFragment = {
  startLine: number;
  endLine: number;
  snippet: string;
  /** Доля совпавших строк окна: 1 значила бы точное совпадение, которого здесь быть не может. */
  score: number;
};

function normalize(line: string) {
  return line.replace(/\s+/g, " ").trim();
}

/** Ближайшее по строкам окно файла к искомому фрагменту; `null` — похожего нет. */
export function nearestFragment(content: string, oldText: string): NearestFragment | null {
  const wanted = oldText.split("\n").map(normalize);
  while (wanted.length && !wanted[0]) wanted.shift();
  while (wanted.length && !wanted.at(-1)) wanted.pop();
  if (!wanted.length) return null;

  const lines = content.split("\n");
  if (!lines.length || wanted.length > lines.length) return null;
  const size = Math.min(wanted.length, MAX_FRAGMENT_LINES);
  const needle = wanted.slice(0, size);
  const limit = Math.min(lines.length, MAX_SCAN_LINES);

  let best: { start: number; score: number } | null = null;
  for (let start = 0; start + size <= limit; start++) {
    let matched = 0;
    for (let offset = 0; offset < size; offset++) {
      if (normalize(lines[start + offset]) === needle[offset]) matched++;
    }
    const score = matched / size;
    if (score >= MIN_SCORE && (!best || score > best.score)) best = { start, score };
    if (score === 1) break;
  }
  if (!best) return null;

  // Окно чуть шире искомого: видно, где именно начинается расхождение в отступах.
  const start = Math.max(0, best.start - 1);
  const end = Math.min(lines.length, best.start + size + 1);
  const snippet = lines.slice(start, end).join("\n").slice(0, MAX_SNIPPET_CHARS);
  return { startLine: start + 1, endLine: end, snippet, score: best.score };
}

/** Текст, который добавляется к ошибке `fs.edit`; пустая строка — подсказки нет. */
export function editMissHint(content: string, oldText: string): string {
  const nearest = nearestFragment(content, oldText);
  if (!nearest) return "";
  return "\nБлижайший фрагмент — строки " + nearest.startLine + "–" + nearest.endLine + ":\n" +
    "```\n" + nearest.snippet + "\n```\n" +
    "Сверь отступы и точный текст: fs.edit требует дословного совпадения.";
}
