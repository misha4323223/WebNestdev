import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PLATFORM_RUNTIME_DIRS, prepareRuntimeDirs } from "./runtime-startup.js";

test("старт создаёт оба временных каталога и не падает без прав на родителя", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wnd-runtime-start-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const lines: string[] = [];
  const result = await prepareRuntimeDirs(root, line => lines.push(line));
  assert.deepEqual(result.failed, []);
  assert.equal(result.created.length, PLATFORM_RUNTIME_DIRS.length);
  for (const name of PLATFORM_RUNTIME_DIRS) {
    assert.equal((await stat(path.join(root, name))).isDirectory(), true, name);
  }
  assert.match(lines.join("\n"), /временные каталоги готовы/);
});

test("недоступный родитель не валит старт, а попадает в failed с причиной", async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), "wnd-runtime-start-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  // Файл вместо каталога: mkdir внутри него невозможен, как и при чужом владельце.
  const root = path.join(base, "not-a-dir");
  await (await import("node:fs/promises")).writeFile(root, "");
  const result = await prepareRuntimeDirs(root, () => undefined);
  assert.equal(result.created.length, 0);
  assert.equal(result.failed.length, PLATFORM_RUNTIME_DIRS.length);
  assert.ok(result.failed.every(item => item.error.length > 0));
});
