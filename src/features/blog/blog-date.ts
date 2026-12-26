/**
 * Дата статьи из данных («23 декабря 2026» или «December 23, 2026») в машинный вид
 * «2026-12-23». Нужна для `<time dateTime>` в карточках и статье; SEO-даты берутся из
 * того же поля через `ruDateToIso` в карте страниц.
 */
const RU_MONTHS: Record<string, number> = {
  января: 1, февраля: 2, марта: 3, апреля: 4, мая: 5, июня: 6,
  июля: 7, августа: 8, сентября: 9, октября: 10, ноября: 11, декабря: 12,
};
const EN_MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

function iso(year: number, month: number | undefined, day: number): string | null {
  if (!month || day < 1 || day > 31) return null;
  return year + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
}

export function blogDateIso(value: string): string | null {
  const text = value.trim();
  const ru = /^(\d{1,2})\s+([а-яё]+)\s+(\d{4})/i.exec(text);
  if (ru) return iso(Number(ru[3]), RU_MONTHS[(ru[2] ?? "").toLowerCase()], Number(ru[1]));
  const en = /^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})/.exec(text);
  if (en) return iso(Number(en[3]), EN_MONTHS[(en[1] ?? "").toLowerCase()], Number(en[2]));
  return null;
}
