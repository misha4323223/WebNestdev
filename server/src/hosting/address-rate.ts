/**
 * Лимит на появление новых публичных адресов.
 *
 * Считаются только два действия: первая успешная публикация сайта и смена адреса уже
 * публиковавшегося сайта. Обычные обновления существующего сайта не учитываются — иначе
 * правка текста упиралась бы в лимит. Правила: новый адрес не чаще одного раза в 30 минут
 * и не больше трёх за скользящие сутки (24 часа).
 *
 * Модуль не читает диск и не знает про HTTP: на вход приходят события с временем, на выходе
 * решение и время ожидания. Поэтому правила проверяются тестами без базы и таймеров.
 */

export const NEW_ADDRESS_LIMITS = {
  /** Минимальная пауза между двумя новыми адресами одного аккаунта. */
  minIntervalMs: 30 * 60_000,
  /** Сколько новых адресов можно занять за скользящее окно. */
  maxPerWindow: 3,
  /** Скользящее окно «сутки». */
  windowMs: 24 * 60 * 60_000,
} as const;

export type NewAddressLimits = {
  minIntervalMs: number;
  maxPerWindow: number;
  windowMs: number;
};

export type NewAddressKind = "first-publish" | "slug-change";

export type NewAddressEvent = {
  id: string;
  userId: string;
  siteId: string;
  slug: string;
  kind: NewAddressKind;
  /** Релиз первой публикации: по нему событие снимается, если сборка упала. */
  releaseId: string;
  createdAt: string;
};

export type NewAddressDecision =
  | { allowed: true }
  | { allowed: false; reason: "interval" | "window"; retryAfterMs: number };

export function evaluateNewAddressLimit(
  events: ReadonlyArray<Pick<NewAddressEvent, "createdAt">>,
  nowMs: number,
  limits: NewAddressLimits = NEW_ADDRESS_LIMITS,
): NewAddressDecision {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const times = events
    .map(event => Date.parse(event.createdAt))
    .filter(time => Number.isFinite(time) && time > now - limits.windowMs)
    .sort((left, right) => left - right);
  if (times.length === 0) return { allowed: true };

  const last = times[times.length - 1]!;
  const intervalEndsAt = last + limits.minIntervalMs;

  if (limits.maxPerWindow > 0 && times.length >= limits.maxPerWindow) {
    // Сколько событий должно истечь, чтобы в окне осталось меньше максимума:
    // при 3 событиях ждём самое старое, при 4 — второе по старшинству и так далее.
    const boundary = times[times.length - limits.maxPerWindow]!;
    const windowEndsAt = boundary + limits.windowMs;
    const retryAt = Math.max(intervalEndsAt, windowEndsAt);
    if (retryAt > now) {
      return { allowed: false, reason: "window", retryAfterMs: retryAt - now };
    }
  }

  if (now < intervalEndsAt) {
    return { allowed: false, reason: "interval", retryAfterMs: intervalEndsAt - now };
  }
  return { allowed: true };
}

/** «45 мин», «1 ч 20 мин» — короткая подпись ожидания для текста ошибки. */
export function formatRetryAfter(ms: number): string {
  const totalMinutes = Math.max(1, Math.ceil(Math.max(0, ms) / 60_000));
  if (totalMinutes < 60) return totalMinutes + " мин";
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? hours + " ч " + minutes + " мин" : hours + " ч";
}

export function newAddressRateLimitMessage(decision: { retryAfterMs: number }): string {
  return (
    "Новый адрес можно публиковать не чаще одного раза в 30 минут и не больше трёх за сутки. " +
    "Повторите попытку через " + formatRetryAfter(decision.retryAfterMs) + "."
  );
}
