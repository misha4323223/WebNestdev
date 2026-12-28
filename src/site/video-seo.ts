/**
 * Данные ролика для поисковой разметки: `VideoObject` в JSON-LD, `video:video` в sitemap
 * и `og:video`. Длительность в статьях хранится строкой «1:19», а поисковикам нужны секунды
 * (sitemap) и формат ISO 8601 `PT1M19S` (JSON-LD).
 */
export type VideoSeo = {
  name: string;
  description: string;
  thumbnailUrl: string;
  contentUrl: string;
  /** Дата публикации ролика, `YYYY-MM-DD`. */
  uploadDate: string;
  durationSeconds: number;
  width: number;
  height: number;
};

/** «1:19» → 79 секунд; если строка не подходит, возвращает null. */
export function parseVideoDuration(value: string): number | null {
  const match = /^(\d+):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  const minutes = Number(match[1]);
  const seconds = Number(match[2]);
  // Нулевой длительности у ролика не бывает: такая запись не должна попасть в разметку.
  if (minutes === 0 && seconds === 0) return null;
  return minutes * 60 + seconds;
}

/** Секунды → `PT1M19S` для `duration` в `VideoObject`. */
export function isoVideoDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return "PT" + (minutes > 0 ? minutes + "M" : "") + (rest > 0 || minutes === 0 ? rest + "S" : "");
}
