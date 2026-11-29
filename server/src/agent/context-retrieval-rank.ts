/**
 * Which project files enter the agent's context when no repository index is available.
 *
 * Pure functions on purpose: the retrieval module needs a sandbox to read excerpts, while the
 * choice of files must be testable without one. Two rules keep it honest:
 *
 * - words are tokenised with Unicode letters, so a Russian task («почини кнопку сохранения») is a
 *   real query instead of an empty set. The old `[^a-z0-9_./-]` pattern dropped Cyrillic entirely,
 *   and a task with no tokens picked the first eight files of the directory walk — that is, random
 *   files;
 * - when nothing in the task matches a path, the answer is the same few orientation files every
 *   time (README, AGENTS.md, package.json, then the shallowest sources) instead of an arbitrary
 *   top-8. The model can always ask for more through fs.read/fs.outline.
 */

export type RankedFile = { file: string; score: number };

export type CandidateFile = RankedFile & {
  /** Сколько слов задачи встретилось в пути: по нему видно, был ли поиск осмысленным. */
  hits: number;
};

/** Путь файла и словами (по частям), и строкой целиком: `orders.ts` и `src/orders.ts`. */
export function contextTokens(text: string): Set<string> {
  return new Set(
    text.normalize("NFKC").toLowerCase()
      .replace(/[^\p{L}\p{N}_./-]+/gu, " ")
      .split(/\s+/)
      .filter(token => token.length >= 3)
      .slice(0, 2000),
  );
}

/** Файлы, которые объясняют проект целиком; они же — фолбэк, когда слова задачи не совпали. */
const ANCHOR_NAMES = /^(package\.json|tsconfig[^/]*\.json|vite\.config\.[cm]?[jt]s|next\.config\.[cm]?[jt]s|README[^/]*|AGENTS\.md|WEBNEST\.md)$/i;
const SOURCE_FILE = /\.(tsx?|jsx?|vue|svelte)$/;
/** Тесты и фикстуры: читать их вместо исходника — потраченный шаг, поэтому в ориентиры не идут. */
const TEST_PATH = /(^|\/)(test|tests|__tests__)\//i;
const TEST_FILE = /\.(test|spec)\.[^/]+$/i;

export function scoreFile(file: string, taskTokens: Set<string>): CandidateFile {
  const fileTokens = contextTokens(file);
  const lower = file.toLowerCase();
  let score = 0;
  let hits = 0;
  for (const token of taskTokens) {
    // Совпадение по части пути ищется подстрокой: `orders` в `src/orders-api.ts` — это попадание,
    // хотя отдельного слова `orders` в токенах пути нет.
    if (fileTokens.has(token) || lower.includes(token)) hits++;
    if (fileTokens.has(token)) score += 8;
    if (lower.includes(token)) score += 3;
  }
  if (SOURCE_FILE.test(file)) score += 1;
  if (/(package\.json|tsconfig|vite\.config|next\.config|README|AGENTS\.md|WEBNEST\.md)$/i.test(file)) score += 2;
  return { file, score, hits };
}

/** Глубина пути: мельче — ближе к точке входа, поэтому раньше в фолбэке. */
function depth(file: string) {
  return file.split("/").length;
}

/**
 * Ориентиры проекта в постоянном порядке. Никакой случайности: одинаковый набор файлов даёт
 * одинаковый контекст на каждом шаге, иначе кэш провайдера обнулялся бы при каждом запуске.
 */
export function anchorFiles(files: string[], limit: number): string[] {
  const anchors = files
    .filter(file => !file.includes("/") && ANCHOR_NAMES.test(file))
    .sort((a, b) => a.localeCompare(b));
  const sources = files
    .filter(file => !anchors.includes(file) && !TEST_PATH.test(file) && !TEST_FILE.test(file) && SOURCE_FILE.test(file))
    .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  return [...anchors, ...sources].slice(0, limit);
}

/**
 * Top files for a task. A task that matched at least one path keeps only matches — the anchors are
 * a fallback for "no idea", not a fixed prefix that would crowd out the real answer.
 */
export function rankCandidateFiles(files: string[], task: string, limit: number): CandidateFile[] {
  const taskTokens = contextTokens(task);
  const ranked = files
    .map(file => scoreFile(file, taskTokens))
    .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  const topical = ranked.filter(item => item.hits > 0).slice(0, limit);
  if (topical.length) return topical;

  const byFile = new Map(ranked.map(item => [item.file, item]));
  return anchorFiles(files, limit)
    .map(file => byFile.get(file))
    .filter((item): item is CandidateFile => Boolean(item));
}
