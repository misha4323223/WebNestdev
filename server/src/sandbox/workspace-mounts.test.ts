import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ensureWorkspaceMountTarget } from "./workspace-mounts.js";

async function project(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "wnd-mounts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("отсутствующая точка монтирования создаётся каталогом", async t => {
  const root = await project(t);
  const target = await ensureWorkspaceMountTarget(root, "node_modules");
  assert.equal(target, path.join(root, "node_modules"));
  assert.equal((await stat(target)).isDirectory(), true);
});

test("существующая точка с верным владельцем не пересоздаётся и не меняет права зря", async t => {
  const root = await project(t);
  let mkdirCalls = 0;
  let chownCalls = 0;
  let chmodCalls = 0;
  await ensureWorkspaceMountTarget(root, "node_modules", {
    stat: async () => ({ isDirectory: () => true, uid: 1000, gid: 1000, mode: 0o775 }),
    mkdir: async () => {
      mkdirCalls++;
    },
    chown: async () => {
      chownCalls++;
    },
    chmod: async () => {
      chmodCalls++;
    },
  });
  assert.equal(mkdirCalls, 0, "каталог уже есть");
  assert.equal(chownCalls, 0, "владелец уже верный");
  assert.equal(chmodCalls, 0, "права уже 775");
});

test("чужие права (root:root от Docker) исправляются на uid контейнера", async t => {
  const root = await project(t);
  let owned: Array<[number, number]> = [];
  let mode = 0;
  await ensureWorkspaceMountTarget(root, "node_modules", {
    stat: async () => ({ isDirectory: () => true, uid: 0, gid: 0, mode: 0o755 }),
    chown: async (_target, uid, gid) => {
      owned = [[uid, gid]];
    },
    chmod: async (_target, value) => {
      mode = value;
    },
  });
  assert.deepEqual(owned, [[1000, 1000]]);
  assert.equal(mode, 0o775);
});

test("файл вместо каталога — понятная ошибка, а не молчаливый docker run", async t => {
  const root = await project(t);
  await ensureWorkspaceMountTarget(root, "node_modules");
  await assert.rejects(
    () => ensureWorkspaceMountTarget(root, "node_modules", {
      stat: async () => ({ isDirectory: () => false, uid: 1000, gid: 1000, mode: 0o644 }),
    }),
    /не каталог/,
  );
});

test("имя с выходом из проекта запрещено", async t => {
  const root = await project(t);
  await assert.rejects(() => ensureWorkspaceMountTarget(root, "../.ssh"), /недопустимое имя/);
  await assert.rejects(() => ensureWorkspaceMountTarget(root, "a/b"), /недопустимое имя/);
  await assert.rejects(() => ensureWorkspaceMountTarget(root, ".."), /недопустимое имя/);
});
