import { test } from "node:test";
import assert from "node:assert/strict";
import { commandSucceeded,countVerificationFailure,finishGateDecision,isVerificationCheck,MAX_VERIFICATION_ATTEMPTS,opensVerificationPending,verificationFailureSummary } from "./verification-policy.js";

/**
 * Проверку запускает модель, а не платформа. Поэтому важно, чтобы её собственные вызовы
 * закрывали пометку «не проверено»: иначе ответ всегда уходил бы с предупреждением.
 */
test("инструменты проверки, которые модель запускает сама, закрывают пометку «не проверено»", () => {
  for (const name of ["project.check", "project.test", "project.verify", "browser.runtime", "browser.scenario"]) {
    assert.equal(isVerificationCheck(name), true, name);
  }
  assert.equal(isVerificationCheck("terminal.exec", { command: "npm run build" }), true);
  assert.equal(isVerificationCheck("terminal.exec", { command: "npm test" }), true);
  assert.equal(isVerificationCheck("terminal.exec", { command: "npx tsc -b --noEmit" }), true);
  assert.equal(isVerificationCheck("terminal.exec", { command: "pnpm lint" }), true);
});

test("установка пакетов, чтение и правки файлов проверкой не считаются", () => {
  assert.equal(isVerificationCheck("terminal.exec", { command: "npm install" }), false);
  assert.equal(isVerificationCheck("terminal.exec", { command: "git status" }), false);
  assert.equal(isVerificationCheck("terminal.exec", { command: "ls -la" }), false);
  assert.equal(isVerificationCheck("terminal.exec"), false);
  assert.equal(isVerificationCheck("preview.start"), false);
  assert.equal(isVerificationCheck("fs.write", { path: "src/App.tsx" }), false);
  assert.equal(isVerificationCheck("npm.install"), false);
});

test("коммит, ключ и запуск предпросмотра не открывают пометку «не проверено»", () => {
  assert.equal(opensVerificationPending("git.commit"), false);
  assert.equal(opensVerificationPending("git.add"), false);
  assert.equal(opensVerificationPending("secrets.request"), false);
  assert.equal(opensVerificationPending("deploy.plan"), false);
  assert.equal(opensVerificationPending("preview.start"), false);
  assert.equal(opensVerificationPending("project.verify"), false);
  assert.equal(opensVerificationPending("fs.write", { path: "src/App.tsx" }), true);
  assert.equal(opensVerificationPending("fs.edit", { path: "styles.css" }), true);
  assert.equal(opensVerificationPending("terminal.exec", { command: "npm run build" }), false);
  assert.equal(opensVerificationPending("npm.install"), true);
});

test("commandSucceeded rejects missing, failed, and signaled command results", () => {
  assert.equal(commandSucceeded({ ok: true, exitCode: 0, signal: null }), true);
  assert.equal(commandSucceeded({ ok: true, exitCode: 1, signal: null }), false);
  assert.equal(commandSucceeded({ ok: false, exitCode: 0, signal: null }), false);
  assert.equal(commandSucceeded({ ok: true, exitCode: 0, signal: "SIGTERM" }), false);
  assert.equal(commandSucceeded(null), false);
});

test("каждая попытка закончить непроверенную работу считается", () => {
  let count = 0;
  count = countVerificationFailure(count);
  assert.equal(count, 1);
  count = countVerificationFailure(count);
  assert.equal(count, 2);
  count = countVerificationFailure(count);
  assert.equal(count, MAX_VERIFICATION_ATTEMPTS);
});

test("a claim of completion gets one reminder, then the answer is delivered unverified", () => {
  // The reported run: the answer was already written, the web pipeline could not verify a change in
  // another app, and three rounds ended in `run.failed`, where the answer disappeared. One reminder
  // is enough to ask for a fix; after it the answer belongs to the user with an honest note.
  assert.equal(finishGateDecision(1), "nudge");
  assert.equal(finishGateDecision(2), "finish-unverified");
  assert.equal(finishGateDecision(MAX_VERIFICATION_ATTEMPTS), "finish-unverified");
});

test("the failure summary names the line to fix, not the whole build log", () => {
  assert.equal(
    verificationFailureSummary({
      ok: false,
      stderr: "",
      stdout: "\n> agency-landing@1.0.0 build\n> tsc -b && vite build\n\nsrc/main.tsx(3,17): error TS2307: Cannot find module './App' or its corresponding type declarations.\n",
    }),
    "src/main.tsx(3,17): error TS2307: Cannot find module './App' or its corresponding type declarations.",
  );
  assert.equal(verificationFailureSummary({
    ok: false,
    failureDetails: [{ name: "app > loads", message: "expected 1, got 2" }],
    stdout: "Tests 1 failed | 2 passed\n",
  }), "expected 1, got 2");
  assert.equal(verificationFailureSummary({ ok: false, failureDetails: [{ name: "test_load" }] }), "тест не прошёл: test_load");
  assert.equal(verificationFailureSummary({ ok: false, reason: "Предпросмотр не запущен", status: {} }), "Предпросмотр не запущен");
  assert.equal(verificationFailureSummary({ ok: false, error: "fetch failed" }), "fetch failed");
  assert.equal(verificationFailureSummary(null), "");
});
