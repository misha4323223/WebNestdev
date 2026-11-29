/**
 * Проверка, которую на этом тарифе пройти нельзя.
 *
 * Отказ «тариф не позволяет собирать серверный проект» — не дефект кода: модель не может его
 * исправить правкой. Пока такой отказ считался обычной неудачной проверкой, запуск трижды
 * просил модель «исправить» причину и заканчивался ошибкой уже после финального ответа.
 *
 * Здесь отказ распознаётся отдельно, чтобы запуск завершился своим ответом и назвал причину:
 * работа сохранена, но не проверена запуском, и для проверки нужен другой тариф.
 */

/** Тот же код, что у `ContainerPreviewPlanError`: отказ по возможности тарифа. */
export const PLAN_FEATURE_REQUIRED = "PLAN_FEATURE_REQUIRED";

export type VerificationBlocker = { code: string; reason: string };

/**
 * Формулировки отказа по тарифу. Узко: обычная ошибка сборки не должна попадать сюда, иначе
 * запуск перестанет просить модель чинить настоящие падения.
 */
const PLAN_REASON =
  /(?:тариф|подписк)[^.?!]{0,140}(?:не позволяет|не разрешает|недоступ|доступен только)|доступен только на [«"]?Премиум|нужен [«"]?Премиум/i;

export function verificationBlockerFromError(error: unknown): VerificationBlocker | null {
  if (typeof error === "string") return blockerFromMessage(error, {});
  if (!error || typeof error !== "object") return null;
  const value = error as Record<string, unknown>;
  const message = typeof value.message === "string" ? value.message : "";
  const block = blockerFromMessage(message, value);
  if (block) return block;
  // Код без читаемой причины тоже отказ: вызывающему важнее не повторять проверку.
  if (value.code === PLAN_FEATURE_REQUIRED) return { code: PLAN_FEATURE_REQUIRED, reason: message.trim() || PLAN_FEATURE_REQUIRED };
  return null;
}

export function verificationBlockerFromOutput(output: unknown): VerificationBlocker | null {
  if (typeof output === "string") return blockerFromMessage(output, {});
  if (!output || typeof output !== "object") return null;
  const value = output as Record<string, unknown>;
  const message = [value.reason, value.error, value.message].find(
    item => typeof item === "string" && item.trim(),
  ) as string | undefined ?? "";
  const block = blockerFromMessage(message, value);
  if (block) return block;
  if (value.code === PLAN_FEATURE_REQUIRED) return { code: PLAN_FEATURE_REQUIRED, reason: message.trim() || PLAN_FEATURE_REQUIRED };
  return null;
}

function blockerFromMessage(message: string, value: Record<string, unknown>): VerificationBlocker | null {
  if (!message.trim() || !PLAN_REASON.test(message)) return null;
  const code = typeof value.code === "string" && value.code.trim() ? value.code : PLAN_FEATURE_REQUIRED;
  return { code, reason: message.replace(/\s+/g, " ").trim() };
}

/**
 * Сообщение модели: проверка недоступна по тарифу, повторять её бессмысленно, работу пора
 * закончить. Это не «проверка не прошла» — исправлять в проекте нечего.
 */
export function blockedVerificationNotice(blocker: VerificationBlocker) {
  return (
    "VERIFICATION BLOCKED BY PLAN: " + blocker.reason +
    " Повторять сборку, dev-сервер или preview бесполезно: это ограничение тарифа, а не дефект проекта. " +
    "Не пытайтесь обойти ограничение. Заканчивайте работу: кратко перечислите, что сделано, " +
    "и прямо скажите, что запуск и проверка проекта требуют «Премиума»."
  );
}

/**
 * Пометка к финальному ответу. Без неё пользователь видел бы «готово» о непроверенной работе;
 * если модель уже назвала причину сама, ответ не дополняется.
 */
export function withBlockedVerificationNote(answer: string, blocker: VerificationBlocker) {
  const trimmed = answer.trim();
  if (/Премиум/i.test(trimmed)) return trimmed;
  const note = "Проверка запуском не выполнена: " + blocker.reason;
  return trimmed ? trimmed + "\n\n" + note : note;
}
