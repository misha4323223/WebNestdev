/**
 * Дата из данных («29 ноября 2026») в машинный вид («2026-11-29»).
 *
 * Даты статей и документов хранятся строкой, потому что их читает человек. Но sitemap и
 * JSON-LD нужен ISO: иначе поисковик не поймёт `lastmod` и `datePublished`. Разбираем ровно
 * тот формат, который лежит в данных: если строка не совпала, лучше не поставить дату вовсе,
 * чем поставить неверную.
 */
const MONTHS: Record<string, number> = {
  января: 1,
  февраля: 2,
  марта: 3,
  апреля: 4,
  мая: 5,
  июня: 6,
  июля: 7,
  августа: 8,
  сентября: 9,
  октября: 10,
  ноября: 11,
  декабря: 12,
};

export function ruDateToIso(value: string): string | null {
  const match = /^(\d{1,2})\s+([а-яё]+)\s+(\d{4})/i.exec(value.trim());
  if (!match) return null;
  const day = Number(match[1]);
  const month = MONTHS[(match[2] ?? "").toLowerCase()];
  const year = Number(match[3]);
  if (!month || day < 1 || day > 31) return null;
  return year + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
}
