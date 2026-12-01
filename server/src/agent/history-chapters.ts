import type { CutChapter } from "./context-budget.js";

/**
 * Главы выброшенной истории.
 *
 * Обрезка контекста выкидывает старые сообщения, и заметка на месте среза помнит только
 * последний срез: следующий срез её не дополняет, а рядом появляется вторая. Здесь тот же
 * материал собирается в одно место и живёт в рабочей памяти — то есть в конце промпта, где
 * обновление заменой не ломает кэш-префикс провайдера.
 *
 * Три правила, из-за которых этот модуль устроен именно так:
 *
 * 1. **Без рекурсивной суммаризации.** Записи главы — это дословные фрагменты оригинальных
 *    сообщений, которые собрал `collectCut`. Здесь они только складываются и обрезаются по
 *    квоте; ни одна запись не пересказывается по тексту другой записи. Поэтому сто срезов не
 *    превращают требование пользователя в «что-то про дизайн».
 * 2. **Цитаты дословно.** Просьбы и выводы агента хранятся как есть (в пределах квоты), а не
 *    пересказом: договорённости живут в словах пользователя.
 * 3. **Детерминированный рендер.** Один и тот же набор записей всегда даёт один и тот же текст:
 *    ни счётчиков, ни времени, ни «выброшено N сообщений». Иначе блок менялся бы на каждом шаге
 *    и обнулял бы кэш префикса.
 */

export type ChapterStore = {
  /** Просьбы пользователя — дословно, новейшие первыми. */
  requests: string[];
  /** Выводы агента — дословно, новейшие первыми. */
  answers: string[];
  /** Что уже сделано с проектом: `fs.edit src/App.tsx`. */
  actions: string[];
  /** Итоги выброшенных результатов инструментов. */
  tools: string[];
};

/** Квоты считаются в записях, а не в символах: так список предсказуем между шагами. */
export const CHAPTER_LIMITS = { requests: 6, answers: 6, actions: 12, tools: 6 } as const;
/** Общий предел блока: он уезжает в каждый запрос, поэтому не имеет права расти бесконечно. */
export const CHAPTERS_CHARS = 2400;
/** Первая просьба диалога остаётся всегда: она задаёт рамку всего проекта. */
const KEEP_FIRST_REQUEST = true;

export function emptyChapters(): ChapterStore {
  return { requests: [], answers: [], actions: [], tools: [] };
}

export function chaptersEmpty(store: ChapterStore | undefined): boolean {
  if (!store) return true;
  return !store.requests.length && !store.answers.length && !store.actions.length && !store.tools.length;
}

/**
 * Порядок записей — хронологический, как в истории. За квотой уходят самые старые, кроме первой
 * просьбы: она рамка проекта, и без неё продолжение отвечает на последнюю реплику в пустоте.
 * Дедупликация идёт по точному тексту: две одинаковые строки — это один факт, а не два.
 */
function mergeList(current: string[], incoming: string[], limit: number, keepFirst: boolean) {
  const merged = [...current, ...incoming].filter(item => item.trim().length > 0);
  const unique: string[] = [];
  for (const item of merged) if (!unique.includes(item)) unique.push(item);
  if (unique.length <= limit) return unique;
  if (!keepFirst) return unique.slice(unique.length - limit);
  return [unique[0], ...unique.slice(unique.length - (limit - 1))];
}

/**
 * Слияние среза с уже накопленными главами. Записи среза пришли из оригиналов, поэтому
 * пересказа здесь нет: списки только объединяются.
 */
export function mergeChapters(store: ChapterStore | undefined, cut: CutChapter): ChapterStore {
  const base = store ?? emptyChapters();
  return {
    requests: mergeList(base.requests, cut.requests, CHAPTER_LIMITS.requests, KEEP_FIRST_REQUEST),
    answers: mergeList(base.answers, cut.answers, CHAPTER_LIMITS.answers, false),
    actions: mergeList(base.actions, cut.actions, CHAPTER_LIMITS.actions, false),
    tools: mergeList(base.tools, cut.tools, CHAPTER_LIMITS.tools, false),
  };
}

/** Сколько записей влезает в квоту по символам: новейшие важнее, первая просьба — всегда. */
function fit(entries: string[], quota: number, keepFirst: boolean): string[] {
  if (!entries.length) return [];
  if (entries.join(" ").length <= quota) return entries;
  const first = keepFirst ? entries[0] : undefined;
  const rest = keepFirst ? entries.slice(1) : entries;
  const kept: string[] = [];
  let used = first ? first.length + 1 : 0;
  for (let index = rest.length - 1; index >= 0; index--) {
    const cost = rest[index].length + 1;
    if (used + cost > quota) break;
    kept.unshift(rest[index]);
    used += cost;
  }
  return first ? [first, ...kept] : kept;
}

/**
 * Текст блока для рабочей памяти. Пустая строка означает «глав нет»: тогда блок не появляется
 * вовсе, чтобы не занимать контекст заголовком без содержимого.
 */
export function renderChapters(store: ChapterStore | undefined): string {
  if (!store || chaptersEmpty(store)) return "";
  const quota = Math.round(CHAPTERS_CHARS / 4);
  const lines = ["Ранние шаги (вне окна, факты сохранены):"];
  const requests = fit(store.requests, quota * 2, KEEP_FIRST_REQUEST);
  if (requests.length) {
    lines.push("Просил: " + requests.map(item => "«" + item + "»").join(" "));
    const skipped = store.requests.length - requests.length;
    if (skipped > 0) lines.push("Ещё " + skipped + " ранних просьб не поместились: если факта нет в проекте, прочитай файлы, а не переспрашивай.");
  }
  const answers = fit(store.answers, quota, false);
  if (answers.length) lines.push("Уже отвечал: " + answers.map(item => "«" + item + "»").join(" "));
  const actions = fit(store.actions, quota, false);
  if (actions.length) lines.push("Сделано с проектом: " + actions.join(", "));
  const tools = fit(store.tools, quota, false);
  if (tools.length) lines.push("Итоги выброшенных результатов: " + tools.join("; "));
  lines.push("Это факты из оригинальных шагов, а не пересказ: не переделывай сделанное и не переспрашивай то, что уже названо.");
  return lines.join("\n");
}
