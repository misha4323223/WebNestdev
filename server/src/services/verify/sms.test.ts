import { test } from "node:test";
import assert from "node:assert/strict";
import { findService, resolveServiceFields } from "../catalog.js";
import { verifyServiceCredential } from "../verify.js";
import { parseSmsAero, parseSmsRu } from "./sms.js";

test("SMS.RU: успешный и отклонённый ответ", () => {
  assert.equal(parseSmsRu({ status: "OK", status_code: 100 }), "SMS.RU · ключ принят");
  assert.throws(() => parseSmsRu({ status: "ERROR", status_code: 201, status_text: "Неверный api_id" }), /Неверный api_id/);
  assert.throws(() => parseSmsRu({ status: "ERROR" }), /отклонил api_id/);
});

test("SMS Aero: успешный и отклонённый ответ", () => {
  assert.equal(parseSmsAero({ success: true, data: null, message: "Successful authorization." }), "SMS Aero · ключ принят");
  assert.throws(() => parseSmsAero({ success: false, message: "Invalid credentials" }), /Invalid credentials/);
  assert.throws(() => parseSmsAero({}), /отклонил ключ/);
});

test("SMS.RU: проверка идёт через auth/check и не отправляет SMS", async () => {
  const service = findService("sms-ru");
  assert.ok(service);
  const fields = resolveServiceFields(service, { apiId: "api-1" });
  let seenUrl = "";
  const fakeFetch = (async (url: string) => {
    seenUrl = String(url);
    return new Response(JSON.stringify({ status: "OK", status_code: 100 }), { status: 200 });
  }) as unknown as typeof fetch;

  const result = await verifyServiceCredential(service, fields, { fetch: fakeFetch });
  assert.match(seenUrl, /sms\.ru\/auth\/check\?api_id=api-1&json=1$/);
  assert.match(result.account, /SMS\.RU/);
});

test("SMS Aero: проверка передаёт e-mail и ключ в Basic Auth", async () => {
  const service = findService("smsaero");
  assert.ok(service);
  const fields = resolveServiceFields(service, { email: "shop@example.ru", apiKey: "key-1" });
  let seenAuth = "";
  const fakeFetch = (async (_url: string, init?: RequestInit) => {
    seenAuth = (init?.headers as Record<string, string>).Authorization;
    return new Response(JSON.stringify({ success: true, data: null }), { status: 200 });
  }) as unknown as typeof fetch;

  const result = await verifyServiceCredential(service, fields, { fetch: fakeFetch });
  assert.equal(seenAuth, "Basic " + Buffer.from("shop@example.ru:key-1", "utf8").toString("base64"));
  assert.match(result.account, /SMS Aero/);
});
