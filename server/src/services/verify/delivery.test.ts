import { test } from "node:test";
import assert from "node:assert/strict";
import { findService, resolveServiceFields } from "../catalog.js";
import { verifyServiceCredential } from "../verify.js";
import { parseCdekCities, parseCdekToken, parseYandexDelivery } from "./delivery.js";

test("СДЭК: разбор токена и справочника", () => {
  assert.equal(parseCdekToken({ access_token: "abc" }), "abc");
  assert.throws(() => parseCdekToken({ error: "invalid_client" }), /не выдал токен/);
  assert.match(parseCdekCities({ cities: [{}] }), /городов в ответе: 1/);
  assert.match(parseCdekCities({}), /доступ подтверждён/);
});

test("СДЭК: получаем токен и читаем города, заказ не создаётся", async () => {
  const service = findService("cdek");
  assert.ok(service);
  const fields = resolveServiceFields(service, { clientId: "client", clientSecret: "secret" });
  const urls: string[] = [];
  let bearer = "";
  const responses = [
    new Response(JSON.stringify({ access_token: "token-1" }), { status: 200 }),
    new Response(JSON.stringify({ cities: [{ code: 44 }] }), { status: 200 }),
  ];
  let index = 0;
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    urls.push(String(url));
    if (urls.length === 2) bearer = (init?.headers as Record<string, string>).Authorization;
    return responses[index++];
  }) as unknown as typeof fetch;

  const result = await verifyServiceCredential(service, fields, { fetch: fakeFetch });
  assert.match(urls[0], /api\.cdek\.ru\/v2\/oauth\/token\?/);
  assert.match(urls[0], /grant_type=client_credentials/);
  assert.match(urls[1], /\/v2\/location\/cities\?country_codes=RU&size=1$/);
  assert.equal(bearer, "Bearer token-1");
  assert.match(result.account, /СДЭК/);
});

test("СДЭК: неверные ключи отклоняются до справочника", async () => {
  const service = findService("cdek");
  assert.ok(service);
  const fields = resolveServiceFields(service, { clientId: "client", clientSecret: "bad" });
  const denied = (async () => new Response('{"error":"invalid_client"}', { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(
    () => verifyServiceCredential(service, fields, { fetch: denied }),
    /СДЭК отклонил ключ \(HTTP 401\)/,
  );
});

test("Яндекс Доставка: поиск заявок подтверждает токен", async () => {
  const service = findService("yandex-delivery");
  assert.ok(service);
  const fields = resolveServiceFields(service, { token: "y2_token" });
  let seenAuth = "";
  let seenBody = "";
  const fakeFetch = (async (_url: string, init?: RequestInit) => {
    seenAuth = (init?.headers as Record<string, string>).Authorization;
    seenBody = String(init?.body);
    return new Response(JSON.stringify({ claims: [{}, {}] }), { status: 200 });
  }) as unknown as typeof fetch;

  const result = await verifyServiceCredential(service, fields, { fetch: fakeFetch });
  assert.equal(seenAuth, "Bearer y2_token");
  assert.equal(seenBody, "{}");
  assert.match(result.account, /заявок в ответе: 2/);
  assert.equal(parseYandexDelivery({}), "Яндекс Доставка · доступ подтверждён");
});

test("Яндекс Доставка: чужой токен отклоняется", async () => {
  const service = findService("yandex-delivery");
  assert.ok(service);
  const fields = resolveServiceFields(service, { token: "bad" });
  const denied = (async () => new Response('{"message":"Unauthorized"}', { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(
    () => verifyServiceCredential(service, fields, { fetch: denied }),
    /Яндекс Доставка отклонил ключ \(HTTP 401\)/,
  );
});
