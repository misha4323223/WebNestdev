/**
 * Календарные сутки платформы — московское время (UTC+3 без перехода на летнее время).
 *
 * По этой границе считаются дневные счётчики, история трат и месячные пулы: иначе в 00:00–03:00
 * по Москве расход попадал бы во вчерашний день, а подпись «сегодня» показывала бы вчерашнюю дату.
 * Отдельный модуль: границу используют счётчик, история, API и тесты.
 */
const PLATFORM_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Дата YYYY-MM-DD по часам платформы. */
export function platformDay(now = new Date()): string {
  return new Date(now.getTime() + PLATFORM_OFFSET_MS).toISOString().slice(0, 10);
}

/** Понедельник текущей календарной недели платформы в формате YYYY-MM-DD. */
export function platformWeekStart(now = new Date()): string {
  const local = new Date(now.getTime() + PLATFORM_OFFSET_MS);
  const date = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
  // getUTCDay(): воскресенье = 0. Для понедельника как первого дня сдвигаем на 6.
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

/** Дни от понедельника до сегодняшнего дня включительно; нужны для подсчёта по дневным файлам. */
export function platformWeekDays(now = new Date()): string[] {
  const start = new Date(platformWeekStart(now) + "T00:00:00.000Z");
  const today = new Date(platformDay(now) + "T00:00:00.000Z");
  const days: string[] = [];
  for (let cursor = start; cursor <= today; cursor = new Date(cursor.getTime() + 86_400_000)) {
    days.push(cursor.toISOString().slice(0, 10));
  }
  return days;
}

/** Предыдущие сутки для даты YYYY-MM-DD. */
export function previousDay(date: string): string {
  return new Date(Date.parse(date + "T00:00:00.000Z") - 86_400_000).toISOString().slice(0, 10);
}

/** Последние `days` дней платформы по возрастанию, последний — сегодня. */
export function platformDaysBack(days: number, now = new Date()): string[] {
  const today = new Date(platformDay(now) + "T00:00:00.000Z");
  const dates: string[] = [];
  for (let index = days - 1; index >= 0; index--) {
    dates.push(new Date(today.getTime() - index * 86_400_000).toISOString().slice(0, 10));
  }
  return dates;
}
