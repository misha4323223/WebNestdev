import test from "node:test";
import assert from "node:assert/strict";
import { classifyCheckFailure } from "./check-failure.js";

// Строки взяты из реального прогона `expo lint` в песочнице без сети: предупреждение Expo идёт
// в stderr раньше ошибки установки, и раньше именно оно попадало в `reason`.
const EXPO_LINT_NO_NETWORK = {
  exitCode: 1,
  signal: null,
  stdout: "",
  stderr: [
    "No ESLint config found. Configuring automatically.",
    "",
    "npm error code EAI_AGAIN",
    "npm error network request to https://registry.npmjs.org/eslint failed, reason: getaddrinfo EAI_AGAIN",
    "npm error network This is a problem related to network connectivity.",
  ].join("\n"),
};

test("expo lint без сети — это missing_tool, а не ошибка кода", () => {
  const failure = classifyCheckFailure(EXPO_LINT_NO_NETWORK);
  assert.equal(failure.kind, "missing_tool");
  assert.match(failure.reason, /EAI_AGAIN/);
  assert.doesNotMatch(failure.reason, /^No ESLint config found/, "предупреждение не должно быть причиной");
  assert.match(failure.nextAction, /не ошибка кода/);
  assert.match(failure.nextAction, /npm\.install/);
});

test("устаревший замок npm ci — тоже missing_tool, с выходом через npm.install", () => {
  const failure = classifyCheckFailure({
    exitCode: 1,
    stderr: [
      "npm error code EUSAGE",
      "npm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.",
      "npm error Missing: eslint@9.39.5 from lock file",
    ].join("\n"),
  });
  assert.equal(failure.kind, "missing_tool");
  assert.match(failure.reason, /EUSAGE/);
});

test("ошибка линтера в исходниках остаётся ошибкой кода", () => {
  const failure = classifyCheckFailure({
    exitCode: 1,
    stderr: [
      "/workspace/app/src/App.tsx",
      "  3:7  error  'title' is assigned a value but never used  no-unused-vars",
      "",
      "✖ 1 problem (1 error, 0 warnings)",
    ].join("\n"),
  });
  assert.equal(failure.kind, "code");
  assert.match(failure.reason, /App\.tsx/);
  assert.match(failure.nextAction, /первую ошибку/);
});

test("ошибка типа tsc — ошибка кода с файлом и позицией", () => {
  const failure = classifyCheckFailure({
    exitCode: 2,
    stderr: "src/server.ts(12,7): error TS2322: Type 'string' is not assignable to type 'number'.",
  });
  assert.equal(failure.kind, "code");
  assert.match(failure.reason, /src\/server\.ts\(12,7\)/);
});

test("таймаут и сигнал — environment, а не дефект исходников", () => {
  assert.equal(classifyCheckFailure({ signal: "SIGKILL", stderr: "" }).kind, "environment");
  assert.equal(
    classifyCheckFailure({ exitCode: null, stderr: "Command timed out after 180000ms" }).kind,
    "environment",
  );
  assert.equal(
    classifyCheckFailure({ exitCode: 1, stderr: "JavaScript heap out of memory" }).kind,
    "environment",
  );
});

test("исчезнувший бинарь линтера — missing_tool", () => {
  assert.equal(
    classifyCheckFailure({ exitCode: 127, stderr: "sh: 1: eslint: not found" }).kind,
    "missing_tool",
  );
});

test("провал без вывода не выдаёт себя за ошибку кода", () => {
  const failure = classifyCheckFailure({ exitCode: 1, stderr: "", stdout: "" });
  assert.equal(failure.kind, "code");
  assert.match(failure.reason, /exit code 1/);
  assert.match(failure.nextAction, /настройка проекта/);
});
