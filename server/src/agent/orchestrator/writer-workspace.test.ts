import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  collectWriterPatches,
  createWriterWorkspace,
  mergeWriterPatches,
  snapshotWriterFiles,
} from "./writer-workspace.js";

async function project() {
  const root = await mkdtemp(path.join(os.tmpdir(), "writer-workspace-"));
  await mkdir(path.join(root, "src"), { recursive: true });
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await mkdir(path.join(root, ".webnestdev"), { recursive: true });
  await writeFile(path.join(root, "src", "a.ts"), "export const a = 1;\n");
  await writeFile(path.join(root, "src", "b.ts"), "export const b = 2;\n");
  await writeFile(path.join(root, "node_modules", "x.js"), "x\n");
  await writeFile(path.join(root, ".webnestdev", "cache"), "cache\n");
  return root;
}

test("копия исполнителя содержит исходники и не тащит зависимости и служебные файлы", async () => {
  const root = await project();
  const workspace = await createWriterWorkspace(root, "run/one", 0);
  try {
    assert.equal(await readFile(path.join(workspace.root, "src", "a.ts"), "utf8"), "export const a = 1;\n");
    await assert.rejects(readFile(path.join(workspace.root, "node_modules", "x.js"), "utf8"));
    await assert.rejects(readFile(path.join(workspace.root, ".webnestdev", "cache"), "utf8"));
    // The copy lives inside the project but outside its history.
    assert.ok(workspace.root.startsWith(root + path.sep));
  } finally {
    await workspace.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("правка копии сливается в проект патчем", async () => {
  const root = await project();
  const workspace = await snapshotWriterFiles(
    await createWriterWorkspace(root, "run-two", 1),
    ["src/a.ts"],
  );
  try {
    await writeFile(path.join(workspace.root, "src", "a.ts"), "export const a = 10;\n");
    const patches = await collectWriterPatches(workspace);
    assert.equal(patches.length, 1);
    assert.match(patches[0].patch, /^--- a\/src\/a.ts/m);
    const merge = await mergeWriterPatches(root, patches);
    assert.deepEqual(merge, { merged: ["src/a.ts"], conflicts: [] });
    assert.equal(await readFile(path.join(root, "src", "a.ts"), "utf8"), "export const a = 10;\n");
  } finally {
    await workspace.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("изменённая база — конфликт, правка исполнителя не применяется", async () => {
  const root = await project();
  const workspace = await snapshotWriterFiles(
    await createWriterWorkspace(root, "run-three", 2),
    ["src/a.ts", "src/b.ts"],
  );
  try {
    await writeFile(path.join(workspace.root, "src", "a.ts"), "export const a = 10;\n");
    await writeFile(path.join(workspace.root, "src", "b.ts"), "export const b = 20;\n");
    // The project moves while the writer works: merging both would overwrite this change.
    await writeFile(path.join(root, "src", "a.ts"), "export const a = 3;\n");
    const merge = await mergeWriterPatches(root, await collectWriterPatches(workspace));
    assert.deepEqual(merge.merged, []);
    assert.equal(merge.conflicts.length, 1);
    assert.match(merge.conflicts[0].reason, /изменился/);
    assert.equal(await readFile(path.join(root, "src", "a.ts"), "utf8"), "export const a = 3;\n");
    assert.equal(await readFile(path.join(root, "src", "b.ts"), "utf8"), "export const b = 2;\n", "успешный файл не применяется вместе с конфликтным");
  } finally {
    await workspace.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
