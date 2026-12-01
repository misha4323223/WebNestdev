/**
 * Скользящее окно на несколько минут: сколько всего событий и сколько из них плохих.
 *
 * Зачем отдельный модуль: у счётчиков провайдера (`provider-telemetry.ts`) есть только итоги за
 * всю жизнь процесса, а алерт должен спрашивать «что происходит сейчас». Итоги за сутки не
 * отличают вспышку отказов от старого, давно починенного сбоя: 2% отказов за месяц — это норма,
 * а 2% за пять минут — падающий маршрут.
 *
 * Хранение — по минутам, не по каждому событию: на маршруте с сотнями запросов список событий рос
 * бы без предела. Минута, число запросов и число плохих — этого хватает, окно получается с
 * точностью до минуты. Ключей не больше `MAX_KEYS`, вытесняется самый давний, как и в памяти
 * маршрутов.
 *
 * Окно покрывает от `windowMs` до `windowMs + 1 мин`: минуты учитываются целиком, включая ту, в
 * которую попадает начало окна. Для порога «доля отказов за пять минут» это не меняет решения —
 * важно, что окно короткое и не смешивает вчерашние отказы с сегодняшними.
 */

const BUCKET_MS = 60_000;
/** Шесть минут: окно в пять минут всегда помещается целиком. */
const MAX_BUCKETS = 6;
const MAX_KEYS = 200;

export const WINDOW_MS = 5 * 60_000;

type Bucket = { minute: number; total: number; bad: number };

export type WindowRate = {
  /** Сколько событий попало в окно. */
  total: number;
  /** Сколько из них плохих. */
  bad: number;
  /** Доля плохих; `null` — событий не было, а не «ноль отказов». */
  share: number | null;
};

const windows = new Map<string, Bucket[]>();

function bucketFor(list: Bucket[], minute: number): Bucket {
  const last = list[list.length - 1];
  if (last && last.minute === minute) return last;
  const created: Bucket = { minute, total: 0, bad: 0 };
  list.push(created);
  while (list.length > MAX_BUCKETS) list.shift();
  return created;
}

function evictOldestKey() {
  while (windows.size > MAX_KEYS) {
    let oldestKey: string | null = null;
    let oldestMinute = Number.POSITIVE_INFINITY;
    for (const [key, list] of windows) {
      const minute = list[list.length - 1]?.minute ?? 0;
      if (minute < oldestMinute) {
        oldestMinute = minute;
        oldestKey = key;
      }
    }
    if (!oldestKey) return;
    windows.delete(oldestKey);
  }
}

/** Одно наблюдение: `total` — событие вообще, `bad` — оно же плохое (отказ, падение). */
export function countWindow(key: string, field: "total" | "bad", now = Date.now()): void {
  const minute = Math.floor(now / BUCKET_MS);
  let list = windows.get(key);
  if (!list) {
    list = [];
    windows.set(key, list);
  }
  // Запись раньше вытеснения: пустой новый ключ выглядел бы самым древним и вытеснял себя же.
  bucketFor(list, minute)[field]++;
  if (windows.size > MAX_KEYS) evictOldestKey();
}

/** Доля плохих событий за окно, заканчивающееся на `now`. */
export function windowRate(key: string, now = Date.now(), windowMs = WINDOW_MS): WindowRate {
  const list = windows.get(key) ?? [];
  const fromMinute = Math.floor((now - windowMs) / BUCKET_MS);
  let total = 0;
  let bad = 0;
  for (const bucket of list) {
    if (bucket.minute < fromMinute) continue;
    total += bucket.total;
    bad += bucket.bad;
  }
  return { total, bad, share: total > 0 ? bad / total : null };
}

/** Тестам и диагностике: сколько ключей сейчас в памяти. */
export function windowKeyCount(): number {
  return windows.size;
}

/** Чистая память — между тестами и прогонами. */
export function resetProviderWindows(): void {
  windows.clear();
}
