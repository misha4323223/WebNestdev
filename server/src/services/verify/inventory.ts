import { asJson, detail, fail, request, type ServiceVerifyDeps } from "./http.js";

export function parseMoysklad(payload: unknown): string {
  const rows = (payload as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(rows)) throw new Error("МойСклад вернул ответ без товаров: " + detail(JSON.stringify(payload)));
  return "МойСклад · товаров в ответе: " + rows.length;
}

export async function verifyMoysklad(fields: Record<string, string>, deps: ServiceVerifyDeps) {
  // Accept-Encoding обязателен: без него МойСклад отвечает 415 ещё до проверки ключа.
  const response = await request("https://api.moysklad.ru/api/remap/1.2/entity/product?limit=1", {
    headers: {
      Authorization: "Bearer " + fields.token,
      "Accept-Encoding": "gzip",
      Accept: "application/json",
    },
  }, "МойСклад", deps);
  if (!response.ok) throw fail("МойСклад", response.status, response.text);
  return parseMoysklad(asJson(response.text, "МойСклад"));
}
