/**
 * Текущая дата для промпта.
 *
 * Без неё модель берёт дату из памяти обучения: пишет прошлый год в документации, в changelog и в
 * «сегодня/вчера». В строке только дата, без часов и минут: она меняется раз в сутки в 00:00 UTC,
 * поэтому префикс-кэш DeepSeek (точное совпадение начала промпта) между запусками не ломает.
 */
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function dateContextLine(now: Date = new Date()): string {
  const date = now.toISOString().slice(0, 10);
  const weekday = WEEKDAYS[now.getUTCDay()] ?? "";
  return (
    "TODAY IS " + date + " (" + weekday + ") UTC. " +
    "Use this date for anything time-related: docs, changelogs, file headers, \"today\" and \"yesterday\". " +
    "Never guess the date from memory."
  );
}
