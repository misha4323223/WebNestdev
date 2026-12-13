import assert from "node:assert/strict";
import test from "node:test";
import { FINAL_CHECK_COMMAND, NO_CHECK_SCRIPT_MARKER, finalCheckPassed, finalCheckUnavailable } from "./final-verification.js";

test("команда проверки берёт тесты, а без них — сборку, и не угадывает раннер", () => {
  assert.match(FINAL_CHECK_COMMAND, /package\.json/);
  assert.match(FINAL_CHECK_COMMAND, /pnpm-lock\.yaml/);
  assert.match(FINAL_CHECK_COMMAND, /yarn\.lock/);
  assert.match(FINAL_CHECK_COMMAND, /bun\.lockb/);
  assert.ok(FINAL_CHECK_COMMAND.includes(NO_CHECK_SCRIPT_MARKER));
  assert.match(FINAL_CHECK_COMMAND, /scripts\.build/);
});

test("проект без проверки не выдаётся за проверенный", () => {
  const output = { ok: false, exitCode: 1, stdout: NO_CHECK_SCRIPT_MARKER + "\n", stderr: "" };
  assert.equal(finalCheckUnavailable(output), true);
  assert.equal(finalCheckPassed(output), false);
});

test("успешные тесты закрывают проверку, упавшие — нет", () => {
  assert.equal(finalCheckPassed({ ok: true, exitCode: 0, signal: null, stdout: "ok\n" }), true);
  assert.equal(finalCheckPassed({ ok: false, exitCode: 1, signal: null, stdout: "fail\n" }), false);
  assert.equal(finalCheckPassed({ ok: true, exitCode: 0, signal: "SIGTERM", stdout: "" }), false);
  assert.equal(finalCheckPassed(null), false);
});
