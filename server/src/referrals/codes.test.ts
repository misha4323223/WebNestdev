import test from "node:test";
import assert from "node:assert/strict";
import { newReferralCode, normalizeReferralCode } from "./codes.js";

test("реферальный код: формат, регистр и границы длины", () => {
  assert.equal(normalizeReferralCode("  AB12CD  "), "ab12cd");
  assert.equal(normalizeReferralCode("a-b9"), "a-b9");
  assert.equal(normalizeReferralCode("abc"), null, "код короче минимума не принимается");
  assert.equal(normalizeReferralCode("x".repeat(33)), null, "код длиннее максимума не принимается");
  assert.equal(normalizeReferralCode("плохой"), null, "буквы вне латиницы не принимаются");
  assert.equal(normalizeReferralCode(""), null);
  assert.equal(normalizeReferralCode(null), null);
});

test("реферальный код: сгенерированный код безопасен в ссылке и однозначен при диктовке", () => {
  const code = newReferralCode();
  assert.match(code, /^[a-z0-9]{8}$/);
  assert.equal(normalizeReferralCode(code), code);
  assert.ok(!/[oil01]/.test(code), "похожие символы не используются");
  assert.notEqual(newReferralCode(), newReferralCode());
});
