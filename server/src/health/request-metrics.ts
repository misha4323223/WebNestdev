/**
 * Счётчики HTTP-ответов по классам.
 *
 * Зачем: доля 5xx была видна только в журнале контейнера, то есть постфактум и без истории.
 * Для алерта «сервер отвечает ошибками» нужен счётчик, который растёт монотонно и отдаётся
 * Prometheus. Классов четыре, без разбивки по маршрутам: маршрутов сотни, а решение «будить
 * человека» принимается по факту 5xx, а не по конкретному URL.
 *
 * Счётчики живут в памяти процесса и начинаются заново после перезапуска — так же, как
 * остальные метрики здесь. Для алертов используется `rate()`, которому это не мешает.
 */

export type ResponseBucket = "2xx" | "3xx" | "4xx" | "5xx";

const counts: Record<ResponseBucket, number> = { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0 };

export function responseBucket(status: number): ResponseBucket {
  if (status >= 500) return "5xx";
  if (status >= 400) return "4xx";
  if (status >= 300) return "3xx";
  return "2xx";
}

/** Один ответ API. Вызывается из хука `onResponse`, поэтому обязан быть дешёвым. */
export function noteResponseStatus(status: number): void {
  counts[responseBucket(status)] += 1;
}

export function responseCounts(): Record<ResponseBucket, number> {
  return { ...counts };
}

/** Только для тестов: сбросить накопленное между проверками. */
export function resetResponseCounts(): void {
  for (const bucket of Object.keys(counts) as ResponseBucket[]) counts[bucket] = 0;
}

export function renderResponseMetrics(): string[] {
  return [
    "# HELP webnestdev_http_responses_total HTTP responses by status class since process start.",
    "# TYPE webnestdev_http_responses_total counter",
    ...(Object.keys(counts) as ResponseBucket[]).map(
      bucket => 'webnestdev_http_responses_total{class="' + bucket + '"} ' + counts[bucket],
    ),
  ];
}
