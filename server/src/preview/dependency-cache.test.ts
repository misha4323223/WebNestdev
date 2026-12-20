import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  cleanupDependencyCache,
  dependencyCacheMarkerPath,
  dependencyCacheMount,
  dependencyCacheMountArgs,
  dependencyNodePaths,
  dependencyEnsureCommand,
  dependencyLockHash,
  dependencyMarkerCommand,
  ensureDependencyCacheLocal,
  removeDependencyCacheLocal,
} from "./dependency-cache.js";

const root = await mkdtemp(path.join(tmpdir(), "webnestdev-dependency-cache-"));
process.env.WEBNESTDEV_PREVIEW_CACHE_DIR = root;
process.env.WEBNESTDEV_PREVIEW_CACHE_HOST_DIR = root;
process.env.WEBNESTDEV_PREVIEW_CACHE = "1";

test("mount points the project's local node_modules at /workspace/node_modules", () => {
  assert.equal(
    dependencyCacheMount({ projectId: "project-a" }),
    path.join(root, "project-a") + ":/workspace/node_modules",
  );
});

test("the mount is passed to Docker with its -v flag", () => {
  assert.deepEqual(dependencyCacheMountArgs({ projectId: "project-a" }), [
    "-v",
    path.join(root, "project-a") + ":/workspace/node_modules",
  ]);
});

test("nodePaths указывает на тот каталог кэша, который смонтирован как node_modules", () => {
  // Сборка функций идёт на хосте и берёт пакеты оттуда же, откуда их видит контейнер:
  // путь на уровень глубже (`<кэш>/node_modules`) пуст, и esbuild не находил внешний пакет.
  const source = dependencyCacheMount({ projectId: "project-a" }).split(":")[0];
  assert.deepEqual(dependencyNodePaths("project-a"), [source]);
  assert.equal(source, path.join(root, "project-a"));
});

test("the install command checks the local marker and only installs on a miss", async () => {
  const project = "command-project";
  const dir = await ensureDependencyCacheLocal(project);
  assert.equal(dir, path.join(root, project));
  const marker = dependencyCacheMarkerPath(project);
  await writeFile(marker, "hash-1", "utf8");

  const command = dependencyEnsureCommand("hash-1");
  assert.match(command, /webnestdev-deps: cached/);
  assert.match(command, /npm install --no-audit --no-fund/);
  assert.match(command, /printf "%s" "hash-1"/);
});

test("метка после npm.install — тот же файл, который проверяет установка", () => {
  const hash = "a".repeat(64);
  assert.equal(
    dependencyMarkerCommand(hash),
    'mkdir -p node_modules && printf "%s" "' + hash + '" > "node_modules/.webnestdev-deps"',
  );
  // Хэш уходит в shell, поэтому всё, кроме sha256 в hex, — ошибка, а не команда.
  assert.throws(() => dependencyMarkerCommand("hash-1"), /sha256/);
});

test("the lock hash changes with package.json and is absent without it", async () => {
  const dir = path.join(root, "hash-project");
  await ensureDependencyCacheLocal("hash-project");
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ dependencies: { vite: "8" } }), "utf8");
  const first = await dependencyLockHash(dir);
  assert.ok(first);
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ dependencies: { vite: "9" } }), "utf8");
  const second = await dependencyLockHash(dir);
  assert.ok(second);
  assert.notEqual(first, second);

  const empty = path.join(root, "no-package");
  await ensureDependencyCacheLocal("no-package");
  assert.equal(await dependencyLockHash(empty), null);
});

test("удаление кэша архивированного проекта убирает только его каталог", async () => {
  const removedId = "archived-project";
  const keptId = "active-project";
  await ensureDependencyCacheLocal(removedId);
  await ensureDependencyCacheLocal(keptId);
  await writeFile(dependencyCacheMarkerPath(removedId), "hash", "utf8");
  await writeFile(dependencyCacheMarkerPath(keptId), "hash", "utf8");

  assert.equal(await removeDependencyCacheLocal(removedId), true);
  assert.equal(await stat(path.join(root, removedId)).catch(() => null), null);
  assert.equal((await stat(path.join(root, keptId))).isDirectory(), true);
  assert.equal(await readFile(dependencyCacheMarkerPath(keptId), "utf8"), "hash");
  assert.equal(await removeDependencyCacheLocal(removedId), false, "повторное удаление — не ошибка");
});

test("при выключенном кэше удаление ничего не трогает", async () => {
  const project = "disabled-cache-project";
  await ensureDependencyCacheLocal(project);
  const previous = process.env.WEBNESTDEV_PREVIEW_CACHE;
  process.env.WEBNESTDEV_PREVIEW_CACHE = "0";
  try {
    assert.equal(await removeDependencyCacheLocal(project), false);
    assert.equal((await stat(path.join(root, project))).isDirectory(), true);
  } finally {
    if (previous === undefined) delete process.env.WEBNESTDEV_PREVIEW_CACHE;
    else process.env.WEBNESTDEV_PREVIEW_CACHE = previous;
  }
});

test("cleanup removes caches idle for more than 30 days and keeps recent ones", async () => {
  const oldId = "old-project";
  const freshId = "fresh-project";
  await ensureDependencyCacheLocal(oldId);
  await ensureDependencyCacheLocal(freshId);
  await writeFile(dependencyCacheMarkerPath(oldId), "old", "utf8");
  await writeFile(dependencyCacheMarkerPath(freshId), "fresh", "utf8");

  const now = Date.now();
  const old = new Date(now - 31 * 24 * 60 * 60_000);
  await utimes(dependencyCacheMarkerPath(oldId), old, old);
  await utimes(path.join(root, oldId), old, old);

  const result = await cleanupDependencyCache({ root, now, ttlMs: 30 * 24 * 60 * 60_000 });
  assert.equal(result.removed, 1);
  assert.equal((await stat(path.join(root, oldId)).catch(() => null)), null);
  assert.equal((await stat(path.join(root, freshId))).isDirectory(), true);
  assert.equal((await readFile(dependencyCacheMarkerPath(freshId), "utf8")), "fresh");
});

test("cleanup удаляет кэш проекта, которого нет в базе, не дожидаясь 30 дней", async () => {
  const orphanId = "deleted-project";
  const liveId = "live-project";
  await ensureDependencyCacheLocal(orphanId);
  await ensureDependencyCacheLocal(liveId);
  const now = Date.now();
  const twoHoursAgo = new Date(now - 2 * 60 * 60_000);
  await utimes(path.join(root, orphanId), twoHoursAgo, twoHoursAgo);

  const result = await cleanupDependencyCache({
    root,
    now,
    ttlMs: 30 * 24 * 60 * 60_000,
    orphanGraceMs: 60 * 60_000,
    liveProjectIds: async () => new Set([liveId]),
  });
  assert.equal(result.removed, 1);
  assert.equal(await stat(path.join(root, orphanId)).catch(() => null), null);
  assert.equal((await stat(path.join(root, liveId))).isDirectory(), true);
});

test.after(async () => {
  delete process.env.WEBNESTDEV_PREVIEW_CACHE_DIR;
  delete process.env.WEBNESTDEV_PREVIEW_CACHE_HOST_DIR;
  delete process.env.WEBNESTDEV_PREVIEW_CACHE;
  await rm(root, { recursive: true, force: true });
});
