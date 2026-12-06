import { test } from "node:test";
import assert from "node:assert/strict";
import { findService, resolveServiceFields } from "../catalog.js";
import { verifyServiceCredential } from "../verify.js";
import { parseMetrikaCounter } from "./analytics.js";

test("Метрика: подпись берётся из названия или адреса счётчика", () => {
  assert.equal(parseMetrikaCounter({ counter: { id: 1, name: "Сайт", site: "example.ru" } }), "Яндекс Метрика · Сайт");
  assert.equal(parseMetrikaCounter({ counter: { id: 2, site: "shop.ru" } }), "Яндекс Метрика · shop.ru");
  assert.throws(() => parseMetrikaCounter({ errors: [{ error: "invalid_token" }] }), /без счётчика/);
});

test("Метрика: проверка читает счётчик и не трогает статистику", async () => {
  const service = findService("yandex-metrika");
  assert.ok(service);
  const fields = resolveServiceFields(service, { counterId: "123", token: "secret" });
  let seenUrl = "";
  let seenAuth = "";
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    seenUrl = String(url);
    seenAuth = (init?.headers as Record<string, string>).Authorization;
    return new Response(JSON.stringify({ counter: { id: 123, name: "Сайт", site: "example.ru" } }), { status: 200 });
  }) as unknown as typeof fetch;

  const result = await verifyServiceCredential(service, fields, { fetch: fakeFetch });
  assert.match(seenUrl, /\/management\/v1\/counter\/123$/);
  assert.equal(seenAuth, "OAuth secret");
  assert.match(result.account, /Сайт/);
});

test("Метрика: отказ провайдера не выдаёт ключ за рабочий", async () => {
  const service = findService("yandex-metrika");
  assert.ok(service);
  const fields = resolveServiceFields(service, { counterId: "123", token: "bad" });
  const denied = (async () => new Response('{"errors":[{"error":"invalid_token"}]}', { status: 403 })) as unknown as typeof fetch;
  await assert.rejects(
    () => verifyServiceCredential(service, fields, { fetch: denied }),
    /Яндекс Метрика отклонил ключ \(HTTP 403\)/,
  );
});
