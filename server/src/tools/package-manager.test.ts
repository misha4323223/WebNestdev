import assert from "node:assert/strict";
import test from "node:test";
import {
  declaredPackageManager,
  installCommandFor,
  lockfileFor,
  lockfileOutOfSync,
  lockfilePackageManager,
  lockfileUpdateCommandFor,
  packageManagerFor,
} from "./package-manager.js";

test("packageManager в package.json важнее lock-файла", () => {
  assert.equal(declaredPackageManager({ packageManager: "pnpm@9.12.0" }), "pnpm");
  assert.equal(packageManagerFor({ packageManager: "yarn@4.1.0" }, ["package-lock.json"]), "yarn");
});

test("lock-файл выбирает менеджер, если packageManager не задан", () => {
  assert.equal(lockfilePackageManager(["package-lock.json"]), "npm");
  assert.equal(packageManagerFor({}, ["pnpm-lock.yaml"]), "pnpm");
  assert.equal(packageManagerFor(null, ["bun.lock"]), "bun");
  assert.equal(packageManagerFor(null, []), "npm");
});

test("неизвестный packageManager не ломает установку", () => {
  assert.equal(declaredPackageManager({ packageManager: "deno@2" }), null);
  assert.equal(packageManagerFor({ packageManager: "deno@2" }, ["yarn.lock"]), "yarn");
});

test("npm использует ci только при своём lock-файле", () => {
  assert.equal(lockfileFor("npm"), "package-lock.json");
  assert.equal(lockfileFor("pnpm"), "pnpm-lock.yaml");
  assert.equal(installCommandFor("npm", false), "npm install --no-audit --no-fund");
  assert.equal(installCommandFor("npm", true), "npm ci --no-audit --no-fund");
  assert.equal(installCommandFor("pnpm", true), "pnpm install --frozen-lockfile");
  assert.equal(installCommandFor("yarn", false), "yarn install");
  assert.equal(installCommandFor("bun", true), "bun install --frozen-lockfile");
});

test("пересборка замка есть только там, где у неё есть отдельная команда", () => {
  assert.equal(
    lockfileUpdateCommandFor("npm"),
    "npm install --package-lock-only --no-audit --no-fund --ignore-scripts",
  );
  assert.equal(lockfileUpdateCommandFor("pnpm"), "pnpm install --lockfile-only");
  assert.equal(lockfileUpdateCommandFor("yarn"), null);
  assert.equal(lockfileUpdateCommandFor("bun"), null);
});

// Строки из реального прогона `npm ci` на замке admin-app: раньше это был просто exitCode 1.
test("рассинхрон замка распознаётся по выводу npm ci", () => {
  const output = [
    "npm error code EUSAGE",
    "npm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.",
    "npm error Missing: eslint@9.39.5 from lock file",
  ].join("\n");
  assert.equal(lockfileOutOfSync(output), true);
  assert.equal(lockfileOutOfSync("npm ERR! code EUSAGE"), true);
  assert.equal(lockfileOutOfSync("npm error code ENOTFOUND"), false);
  assert.equal(lockfileOutOfSync("error TS2322: Type 'string' is not assignable"), false);
});
