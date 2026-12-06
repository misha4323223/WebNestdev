import { test } from "node:test";
import assert from "node:assert/strict";
import { findService, resolveServiceFields } from "../catalog.js";
import { verifyServiceCredential } from "../verify.js";
import { parseMoysklad } from "./inventory.js";

test("МойСклад: разбор списка товаров", () => {
  assert.equal(parseMoysklad({ rows: [{}] }), "МойСклад · товаров в ответе: 1");
  assert.throws(() => parseMoysklad({ errors: [{ error: "Unauthorized" }] }), /без товаров/);
});

test("МойСклад: проверка читает товар с обязательным gzip", async () => {
  const service = findService("moysklad");
  assert.ok(service);
  const fields = resolveServiceFields(service, { token: "token-1" });
  let seenAuth = "";
  let seenEncoding = "";
  const fakeFetch = (async (_url: string, init?: RequestInit) => {
    seenAuth = (init?.headers as Record<string, string>).Authorization;
    seenEncoding = (init?.headers as Record<string, string>)["Accept-Encoding"];
    return new Response(JSON.stringify({ rows: [{}] }), { status: 200 });
  }) as unknown as typeof fetch;

  const result = await verifyServiceCredential(service, fields, { fetch: fakeFetch });
  assert.equal(seenAuth, "Bearer token-1");
  assert.equal(seenEncoding, "gzip");
  assert.match(result.account, /товаров в ответе: 1/);
});

test("МойСклад: ответ 415 объясняется как отказ провайдера", async () => {
  const service = findService("moysklad");
  assert.ok(service);
  const fields = resolveServiceFields(service, { token: "bad" });
  const denied = (async () => new Response('{"errors":[{"error":"Unsupported Media Type"}]}', { status: 415 })) as unknown as typeof fetch;
  await assert.rejects(
    () => verifyServiceCredential(service, fields, { fetch: denied }),
    /МойСклад отклонил ключ \(HTTP 415\)/,
  );
});
