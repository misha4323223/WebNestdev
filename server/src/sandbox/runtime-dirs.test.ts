import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ensureRuntimeDir } from "./runtime-dirs.js";

test("временный каталог создаётся вместе с отсутствующим родителем", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "wnd-runtime-dirs-"));
  const dir = path.join(root, ".secret-runtime", "project");
  assert.equal(await ensureRuntimeDir(dir), dir);
  assert.ok((await stat(path.join(root, ".secret-runtime"))).isDirectory());
  assert.ok((await stat(dir)).isDirectory());
});
