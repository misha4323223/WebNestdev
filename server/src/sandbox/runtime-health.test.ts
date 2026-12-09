import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runtimeDirsHealth } from "./runtime-health.js";

test("отсутствующие временные каталоги при записываемом корне — это ok", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wnd-runtime-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const health = await runtimeDirsHealth(root);
  assert.equal(health.rootWritable, true);
  assert.equal(health.ok, true, "каталоги создаст сам API при первом предпросмотре");
  assert.equal(health.dirs.length, 2);
  assert.equal(health.dirs[0]?.exists, false);
});

test("существующий записываемый временный каталог — ok", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wnd-runtime-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".secret-runtime-ca"));
  const health = await runtimeDirsHealth(root);
  assert.equal(health.ok, true);
  const ca = health.dirs.find(dir => dir.path.endsWith(".secret-runtime-ca"));
  assert.equal(ca?.writable, true);
  assert.equal(ca?.exists, true);
});

test("несуществующий корень — не ok и не исключение", async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), "wnd-runtime-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const health = await runtimeDirsHealth(path.join(base, "gone"));
  assert.equal(health.rootWritable, false);
  assert.equal(health.ok, false);
});
