import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { workspacePresence } from "./workspace-presence.js";

test("существующая рабочая папка — present, отметка архива не читается", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wnd-presence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let asked = 0;
  const presence = await workspacePresence(root, async () => {
    asked++;
    return null;
  });
  assert.equal(presence, "present");
  assert.equal(asked, 0);
});

test("архивный проект без каталога — archived, а не потеря", async t => {
  const root = path.join(await mkdtemp(path.join(os.tmpdir(), "wnd-presence-")), "gone");
  t.after(() => rm(path.dirname(root), { recursive: true, force: true }));
  assert.equal(await workspacePresence(root, async () => ({ projectId: "p1" })), "archived");
});

test("активный проект без каталога — lost", async t => {
  const root = path.join(await mkdtemp(path.join(os.tmpdir(), "wnd-presence-")), "gone");
  t.after(() => rm(path.dirname(root), { recursive: true, force: true }));
  assert.equal(await workspacePresence(root, async () => null), "lost");
});

test("ошибка чтения отметки архива не превращает потерю в архив", async t => {
  const root = path.join(await mkdtemp(path.join(os.tmpdir(), "wnd-presence-")), "gone");
  t.after(() => rm(path.dirname(root), { recursive: true, force: true }));
  assert.equal(
    await workspacePresence(root, async () => {
      throw new Error("база недоступна");
    }),
    "lost",
  );
});
