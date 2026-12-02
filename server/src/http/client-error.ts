/**
 * Ответ на ошибку, которую Fastify уже считает ошибкой клиента.
 *
 * Fastify сам присваивает `statusCode` 4xx своим ошибкам разбора запроса: например, пустое
 * тело при `Content-Type: application/json` — это `FST_ERR_CTP_EMPTY_JSON_BODY` с кодом 400.
 * Обработчик ошибок разбирал только свои классы (`instanceof`) и Zod, поэтому такой ответ
 * уходил в общую ветку и превращался в 500 «Внутренняя ошибка сервера». На проде это уже
 * видно: `POST /api/projects/:id/client-database` с заголовком JSON и пустым телом отвечал
 * 500 дважды подряд, хотя ошибка клиентская.
 *
 * Здесь принимаются только 4xx с текстовым сообщением: 5xx остаются в общей ветке с логом,
 * чтобы сбой сервера не выглядел как ошибка клиента.
 */

export type ClientHttpError = { statusCode: number; code: string; message: string };

export function clientHttpError(error: unknown): ClientHttpError | null {
  if (!error || typeof error !== "object") return null;
  const candidate = error as { statusCode?: unknown; code?: unknown; message?: unknown };
  if (typeof candidate.statusCode !== "number" || !Number.isInteger(candidate.statusCode)) return null;
  if (candidate.statusCode < 400 || candidate.statusCode > 499) return null;
  if (typeof candidate.message !== "string" || !candidate.message) return null;
  return {
    statusCode: candidate.statusCode,
    code: typeof candidate.code === "string" && candidate.code ? candidate.code : "CLIENT_ERROR",
    message: candidate.message,
  };
}
