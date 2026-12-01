/**
 * Пометка к финальному ответу: работа сохранена, но запуском не проверена.
 *
 * У отказа по тарифу уже была своя заметка (`verification-blocker.ts`). Тот же принцип нужен двум
 * другим исходам: модель явно отказалась от проверки (`verification.waive`), или правка лежит в
 * приложении, которое веб-конвейер не собирает. Без пометки пользователь читал бы такой ответ как
 * полностью проверенный, а причина оставалась бы только в системном сообщении модели.
 *
 * Ответ не дополняется, если модель уже сказала об этом сама: две пометки подряд читаются как
 * оправдание, а не как факт.
 */

export const UNVERIFIED_NOTE_PREFIX = "Проверка запуском не выполнена: ";

/** Модель уже назвала непроверенную работу — вторая пометка только повторяет её. */
const ALREADY_STATED = /не проверен|не проверял|не запускал|не прогонял/i;

const MAX_REASON_CHARS = 300;

export function withUnverifiedNote(answer: string, reason: string) {
  const trimmed = answer.trim();
  const value = reason.replace(/\s+/g, " ").trim().replace(/[.。]+$/, "").slice(0, MAX_REASON_CHARS);
  if (!value) return trimmed;
  if (!trimmed) return UNVERIFIED_NOTE_PREFIX + value + ".";
  if (ALREADY_STATED.test(trimmed)) return trimmed;
  return trimmed + "\n\n" + UNVERIFIED_NOTE_PREFIX + value + ".";
}

/**
 * Заметка модели после `verification.waive`: гейт закрыт, ответ нужно дать сейчас и назвать в нём
 * то, что осталось непроверенным.
 */
export function verificationWaivedNotice(reason: string) {
  const value = reason.replace(/\s+/g, " ").trim().slice(0, MAX_REASON_CHARS) || "причина не названа";
  return "VERIFICATION WAIVED FOR THIS RUN: " + value + ". The verification gate is closed: answer the user now, " +
    "name exactly what was not run and why, and do not claim that the result works. " +
    "The final answer automatically carries «" + UNVERIFIED_NOTE_PREFIX.trim() + "».";
}
