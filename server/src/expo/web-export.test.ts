import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { expoWebExportPlan } from "./web-export.js";

const EXPO_DEPS = {
  dependencies: { expo: "~54.0.0", "react-native": "0.81.0" },
};

async function appDir(withBinary: boolean, name = "mobile") {
  const root = await mkdtemp(path.join(os.tmpdir(), "expo-web-"));
  const app = path.join(root, name);
  await mkdir(app, { recursive: true });
  await writeFile(path.join(app, "package.json"), "{}", "utf8");
  if (withBinary) {
    const bin = path.join(app, "node_modules", ".bin");
    await mkdir(bin, { recursive: true });
    await writeFile(path.join(bin, "expo"), "#!/usr/bin/env node\n", "utf8");
  }
  return { root, app };
}

test("не Expo-приложение не получает проверку сборкой", async () => {
  const { root, app } = await appDir(true);
  const plan = await expoWebExportPlan({ appRoot: app, sandboxRoot: root, packageJson: { dependencies: { react: "19" } } });
  assert.equal(plan.ok, false);
  assert.equal(plan.ok === false && plan.notExpo, true);
});

test("без react-dom и react-native-web это not_configured, а не провал", async () => {
  const { root, app } = await appDir(true);
  const plan = await expoWebExportPlan({ appRoot: app, sandboxRoot: root, packageJson: EXPO_DEPS });
  assert.equal(plan.ok, false);
  assert.equal(plan.ok === false && plan.notExpo, undefined);
  assert.match(plan.ok === false ? plan.reason : "", /react-dom/);
});

test("без локального expo план называет установку, а не запускает команду", async () => {
  const { root, app } = await appDir(false);
  const plan = await expoWebExportPlan({
    appRoot: app,
    sandboxRoot: root,
    packageJson: { dependencies: { ...EXPO_DEPS.dependencies, "react-dom": "19", "react-native-web": "~0.21.0" } },
  });
  assert.equal(plan.ok, false);
  assert.match(plan.ok === false ? plan.reason : "", /npm\.install/);
});

test("готовое приложение получает команду экспорта в .webnestdev вне каталога приложения", async () => {
  const { root, app } = await appDir(true);
  const plan = await expoWebExportPlan({
    appRoot: app,
    sandboxRoot: root,
    packageJson: { dependencies: { ...EXPO_DEPS.dependencies, "react-dom": "19", "react-native-web": "~0.21.0" } },
  });
  assert.equal(plan.ok, true);
  if (plan.ok !== true) return;
  assert.match(plan.command, /expo export --platform web/);
  assert.match(plan.command, /--output-dir '\.\.\/\.webnestdev\/expo-web'/);
  assert.match(plan.command, /EXPO_NO_TELEMETRY=1/);
  assert.equal(plan.outputDir, path.join(root, ".webnestdev", "expo-web"));
});
