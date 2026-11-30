import path from "node:path";

/**
 * Кэш повторного чтения файла в одном запуске.
 *
 * Зачем он нужен: первый `fs.read` уже положил текст в историю, и второй такой же ответ — это
 * вторая копия тех же тысяч символов в контексте. Поэтому повтор возвращает короткий маркер
 * `{cached:true}` с началом окна, а полный текст доступен через `fresh:true`.
 *
 * Где он ошибается: когда обрезка контекста вырезала первое чтение, экономить уже нечего — в
 * истории этого текста нет, а маркер отдаёт только 800 символов. Поэтому рантайм сбрасывает
 * записи по путям, чей результат обрезка тронула (`forgetReadPaths`), и повторное чтение снова
 * полноценное. Модуль отдельный, чтобы об этом знал и агент, и инструменты, без циклических
 * импортов через весь набор файловых инструментов.
 *
 * Кэш живёт в памяти процесса и привязан к запуску: между запусками история другая, и reuse был
 * бы ошибкой.
 */

export type ReadCacheEntry = {
  hash: string;
  preview: string;
  totalChars: number;
  /** Фактическая длина окна до обрезки preview: по ней видно, попал ли весь ответ в кэш. */
  fullChars: number;
  offset?: number;
  limit?: number;
  lineStart?: number;
  lineEnd?: number;
  totalLines?: number;
  nextLineStart?: number;
  truncated: boolean;
  nextOffset?: number;
};

const readCache = new Map<string, ReadCacheEntry>();
const READ_CACHE_ENTRIES = 192;
export const CACHED_READ_PREVIEW_CHARS = 800;

function cachePath(value: string) {
  return path.normalize(value).replace(/^\.\//, "").replace(/\\/g, "/");
}

export function readCacheKey(projectId: string, runId: string, file: string, window: string) {
  return projectId + "\u0000" + runId + "\u0000" + cachePath(file) + "\u0000" + window;
}

export function readCacheGet(key: string) {
  return readCache.get(key);
}

export function rememberRead(key: string, entry: ReadCacheEntry) {
  readCache.delete(key);
  readCache.set(key, entry);
  while (readCache.size > READ_CACHE_ENTRIES) {
    const oldest = readCache.keys().next().value;
    if (oldest === undefined) break;
    readCache.delete(oldest);
  }
}

/** Сброс всех окон одного файла: после правки старое содержимое больше не актуально. */
export function invalidateReadCache(projectId: string, runId: string, file: string) {
  const prefix = projectId + "\u0000" + runId + "\u0000" + cachePath(file) + "\u0000";
  for (const key of readCache.keys()) if (key.startsWith(prefix)) readCache.delete(key);
}

/**
 * Сброс по списку путей — для рантайма: результат этих чтений вырезан из контекста, поэтому
 * повтор должен вернуть текст, а не маркер.
 */
export function forgetReadPaths(projectId: string, runId: string, files: readonly string[]) {
  for (const file of files) invalidateReadCache(projectId, runId, file);
}

/** Только для тестов: размер и полная очистка. */
export function readCacheSize() {
  return readCache.size;
}

export function resetReadCache() {
  readCache.clear();
}
