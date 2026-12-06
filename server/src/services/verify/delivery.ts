import { asJson, detail, fail, request, type ServiceVerifyDeps } from "./http.js";

/** СДЭК: OAuth 2.0 client_credentials, токен живёт час. */
export function parseCdekToken(payload: unknown): string {
  const root = payload as { access_token?: unknown } | null;
  if (!root || typeof root.access_token !== "string" || !root.access_token) {
    throw new Error("СДЭК не выдал токен: " + detail(JSON.stringify(payload)));
  }
  return root.access_token;
}

export function parseCdekCities(payload: unknown): string {
  const cities = (payload as { cities?: unknown } | null)?.cities;
  return "СДЭК · доступ подтверждён" + (Array.isArray(cities) ? " · городов в ответе: " + cities.length : "");
}

export async function verifyCdek(fields: Record<string, string>, deps: ServiceVerifyDeps) {
  const query = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: fields.clientId,
    client_secret: fields.clientSecret,
  });
  const tokenResponse = await request("https://api.cdek.ru/v2/oauth/token?" + query.toString(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: "",
  }, "СДЭК", deps);
  if (!tokenResponse.ok) throw fail("СДЭК", tokenResponse.status, tokenResponse.text);
  const token = parseCdekToken(asJson(tokenResponse.text, "СДЭК"));

  // Читающий справочник: заказ не создаётся и деньги не списываются.
  const cities = await request("https://api.cdek.ru/v2/location/cities?country_codes=RU&size=1", {
    headers: { Authorization: "Bearer " + token, Accept: "application/json" },
  }, "СДЭК", deps);
  if (!cities.ok) throw fail("СДЭК", cities.status, cities.text);
  return parseCdekCities(asJson(cities.text, "СДЭК"));
}

/** Яндекс Доставка: токен выдаётся в кабинете, OAuth-обмена нет. */
export function parseYandexDelivery(payload: unknown): string {
  const claims = (payload as { claims?: unknown } | null)?.claims;
  return "Яндекс Доставка · доступ подтверждён" + (Array.isArray(claims) ? " · заявок в ответе: " + claims.length : "");
}

export async function verifyYandexDelivery(fields: Record<string, string>, deps: ServiceVerifyDeps) {
  // Поиск заявок с пустым фильтром — чтение. Заявка не создаётся, курьер не вызывается.
  const response = await request("https://b2b.taxi.yandex.net/b2b/cargo/integration/v2/claims/search", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + fields.token,
      "Content-Type": "application/json",
      "Accept-Language": "ru",
      Accept: "application/json",
    },
    body: "{}",
  }, "Яндекс Доставка", deps);
  if (!response.ok) throw fail("Яндекс Доставка", response.status, response.text);
  return parseYandexDelivery(asJson(response.text, "Яндекс Доставка"));
}
