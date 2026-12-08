import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildsForApp, parseBuildStore, readBuildStore, rememberBuild, updateStoredBuild } from "./build-store.js";

test("битый или чужой файл читается как пустой список, а не как ошибка", () => {
  assert.deepEqual(parseBuildStore("не json"), []);
  assert.deepEqual(parseBuildStore("{}"), []);
  assert.deepEqual(parseBuildStore(JSON.stringify({ version: 1, builds: [{ url: "без id" }] })), []);
});

test("запись и обновление сборки переживает чтение с диска", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "expo-builds-"));
  assert.deepEqual(await readBuildStore(root), [], "отсутствие файла — это пустой список");

  await rememberBuild(root, {
    id: "11111111-2222-3333-4444-555555555555",
    url: "https://expo.dev/builds/1",
    platform: "android",
    profile: "production",
    status: "IN_QUEUE",
    appCwd: "mobile",
  });
  const stored = await readBuildStore(root);
  assert.equal(stored.length, 1);
  assert.equal(stored[0]?.status, "IN_QUEUE");
  assert.match(stored[0]?.startedAt ?? "", /^\d{4}-\d{2}-\d{2}T/);

  assert.equal(await updateStoredBuild(root, "unknown", { status: "FINISHED" }), false);
  assert.equal(await updateStoredBuild(root, stored[0]!.id, { status: "FINISHED", completedAt: "2026-12-08T10:00:00Z" }), true);
  const updated = (await readBuildStore(root))[0]!;
  assert.equal(updated.status, "FINISHED");
  assert.equal(updated.completedAt, "2026-12-08T10:00:00Z");

  // Приложение в корне и приложение в подкаталоге не смешиваются.
  await rememberBuild(root, {
    id: "99999999-2222-3333-4444-555555555555",
    url: null,
    platform: "ios",
    profile: "production",
    status: "NEW",
    appCwd: "",
  });
  const all = await readBuildStore(root);
  assert.equal(all.length, 2);
  assert.equal(buildsForApp(all, "mobile").length, 1);
  assert.equal(buildsForApp(all, "").length, 1);
  assert.equal(buildsForApp(all, "apps/admin").length, 0);
  assert.equal(all[0]?.appCwd, "", "свежая сборка сверху");
});

test("хранилище держит не больше пяти сборок", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "expo-builds-"));
  for (let index = 0; index < 7; index++) {
    await rememberBuild(root, {
      id: "build-" + index,
      url: null,
      platform: "android",
      profile: "production",
      status: "NEW",
      appCwd: "",
    });
  }
  assert.equal((await readBuildStore(root)).length, 5);
});
