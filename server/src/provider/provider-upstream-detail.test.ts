import assert from "node:assert/strict";
import test from "node:test";
import { ProviderHttpError, parseUpstreamDetail } from "./provider-errors.js";

// Ровно эта форма пришла от deepinfra/baseten/modal: снаружи «Некорректный запрос», внутри —
// настоящая причина. Раньше она терялась, и разбор отказа превращался в угадывание.
const REFUSAL = JSON.stringify({
  error: {
    code: "BAD_REQUEST",
    message: "Некорректный запрос.",
    metadata: { raw: 'Validation: Function at index 0 has an invalid name: "fs.grep". Only a-z, A-Z, 0-9, underscores, and dashes are allowed.' },
    trace_id: "6c053bfc-bfe4-4dc3-8576-6c1d8d568c65",
  },
  trace_id: "6c053bfc-bfe4-4dc3-8576-6c1d8d568c65",
});

test("причина провайдера попадает в сообщение об ошибке", () => {
  const error = new ProviderHttpError(400, REFUSAL);
  assert.equal(error.code, "BAD_REQUEST");
  assert.match(error.message, /invalid name/);
  assert.match(error.message, /fs\.grep/);
  assert.equal(error.upstreamDetail?.includes("fs.grep"), true);
});

test("без metadata.raw сообщение остаётся прежним", () => {
  const body = '{"error":{"code":"BAD_REQUEST","message":"Некорректный запрос."},"trace_id":"x"}';
  const error = new ProviderHttpError(400, body);
  assert.equal(parseUpstreamDetail(body), undefined);
  assert.match(error.message, /Некорректный запрос/);
});

test("не-JSON ответ не ломает разбор", () => {
  assert.equal(parseUpstreamDetail("<html>502 Bad Gateway</html>"), undefined);
  const error = new ProviderHttpError(502, "<html>502 Bad Gateway</html>");
  assert.equal(error.code, "UNAVAILABLE");
});
