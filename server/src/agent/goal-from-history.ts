/**
 * Цель запуска не должна становиться словом «продолжай».
 *
 * Рабочее состояние строилось из последней реплики, поэтому после «продолжай» модель видела
 * цель «продолжай», а не задачу, которую продолжает. План это частично компенсировал, но не
 * заменял: план говорит «что делать», цель — «зачем».
 *
 * Здесь только выбор текста: если реплика — короткое продолжение и есть незавершённая работа
 * (план или развёртывание), целью становится предыдущая содержательная просьба пользователя из
 * истории. Ничего не хранится в базе и не переписывает историю.
 */
const CONTINUATION_WORDS = new Set([
  "продолжай", "продолжи", "продолжаем", "дальше", "да", "давай", "ок", "окей", "хорошо",
  "поехали", "погнали", "continue", "carry", "go", "yes", "ok", "okay", "next",
]);

/**
 * Короткое «продолжай/да/ок» — знак продолжать, а не новая задача. Ограничение по числу слов
 * важно: «продолжай работу над оплатой» уже называет тему и должно остаться целью само по себе.
 */
export function isContinuation(task: string): boolean {
  const words = task.trim().toLowerCase().replace(/[.,!?…]+$/g, "").split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 3) return false;
  return CONTINUATION_WORDS.has(words[0] ?? "");
}

/**
 * Последняя содержательная просьба: пустые реплики и чистые «продолжай» пропускаются.
 *
 * Нужна не только для выбора цели, но и для рабочего состояния: оно должно нести незавершённую
 * просьбу само, чтобы продолжение, написанное другими словами («делай», «погнали», «ну?»), не
 * оставалось без контекста. Точный список слов здесь — подсказка, а не условие работы.
 */
export function lastSubstantiveRequest(messages: readonly string[]): string | undefined {
  return [...messages]
    .reverse()
    .map(message => message.trim())
    .find(message => message && !isContinuation(message));
}

export function resolveObjective(input: {
  task: string;
  previousUserMessages: readonly string[];
  hasActivePlan: boolean;
  /**
   * Незавершённый `deploy_project.md`. Развёртывание переживает перезагрузку и новый чат и может
   * идти без `plan.update`, поэтому «продолжай» — это продолжение деплоя и без плана шагов.
   */
  hasActiveDeploy?: boolean;
}): string {
  const task = input.task.trim();
  if (!task) return input.previousUserMessages.at(-1)?.trim() || "продолжить работу над проектом";
  const activeWork = input.hasActivePlan || input.hasActiveDeploy === true;
  if (!activeWork || !isContinuation(task)) return task;
  return lastSubstantiveRequest(input.previousUserMessages) ?? task;
}
