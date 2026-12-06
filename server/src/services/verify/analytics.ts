import { asJson, detail, fail, request, type ServiceVerifyDeps } from "./http.js";

/** Management API отдаёт счётчик в обёртке `counter`; для подписи хватает названия и адреса. */
export function parseMetrikaCounter(payload: unknown): string {
  const root = payload as { counter?: { id?: unknown; name?: unknown; site?: unknown } } | null;
  const counter = root?.counter;
  if (!counter || counter.id === undefined || counter.id === null) {
    throw new Error("Яндекс Метрика вернула ответ без счётчика: " + detail(JSON.stringify(payload)));
  }
  const label = [counter.name, counter.site].find(value => typeof value === "string" && value) as string | undefined;
  return "Яндекс Метрика · " + (label || String(counter.id));
}

export async function verifyMetrika(fields: Record<string, string>, deps: ServiceVerifyDeps) {
  const url = "https://api-metrika.yandex.net/management/v1/counter/" + encodeURIComponent(fields.counterId);
  const response = await request(url, {
    headers: { Authorization: "OAuth " + fields.token, Accept: "application/json" },
  }, "Яндекс Метрика", deps);
  if (!response.ok) throw fail("Яндекс Метрика", response.status, response.text);
  return parseMetrikaCounter(asJson(response.text, "Яндекс Метрика"));
}
