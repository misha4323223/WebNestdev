/**
 * Заголовок шага плана показывает человеку, поэтому в нём не должно быть мусора от модели.
 * Деградировавший ответ иногда повторяет одну фразу, слово или символ много раз подряд
 * («Проверить Проверить Проверить…»). Такой заголовок не сохраняем как есть: повторяющуюся
 * часть сворачиваем до одного раза, а длину ограничиваем тем же пределом, что и у плана.
 */
export const MAX_PLAN_TITLE_CHARS = 200;

/** Повтор одной и той же фразы через пробел: «Шаг A Шаг A Шаг A». */
const REPEATED_PHRASE = /^(.{2,100}?)(?:\s*\1){2,}$/iu;

/** Серия из одного и того же символа: «!!!!!!!!!!» или «аааааааааа». */
const REPEATED_CHAR = /(\S)\1{5,}/gu;

function normalizeWord(word: string): string {
  return word.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, "").toLocaleLowerCase("ru");
}

/**
 * Оставляет от серии одинаковых подряд идущих слов одно слово: «шаг шаг шаг» → «шаг».
 * Два одинаковых слова подряд не трогаем: это может быть обычная речь, а не сбой модели.
 */
function collapseWordRuns(value: string): string {
  const words = value.split(" ");
  const result: string[] = [];
  let index = 0;
  while (index < words.length) {
    const word = words[index]!;
    const key = normalizeWord(word);
    let end = index + 1;
    if (key) {
      while (end < words.length && normalizeWord(words[end]!) === key) end++;
    }
    if (key && end - index >= 3) {
      result.push(word);
      index = end;
    } else {
      result.push(word);
      index++;
    }
  }
  return result.join(" ");
}

export function cleanPlanTitle(value: string): string {
  let title = value.replace(/\s+/g, " ").trim();
  if (!title) return "";
  const phrase = title.match(REPEATED_PHRASE);
  if (phrase?.[1]) title = phrase[1].trim();
  title = collapseWordRuns(title);
  title = title.replace(REPEATED_CHAR, "$1$1");
  return title.slice(0, MAX_PLAN_TITLE_CHARS).trim();
}
