import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ObjectStore } from "./object-store.js";

// Каталоги задаются до импорта модулей: sandbox/config.ts и storage-quota.ts читают окружение
// один раз при загрузке. Тест идёт в отдельном процессе (node --test), поэтому это безопасно.
const work = await mkdtemp(path.join(tmpdir(), "project-archive-"));
process.env.WEBNESTDEV_DATA_DIR = path.join(work, "data");
process.env.WEBNESTDEV_NODE_ID = "local";
process.env.WEBNESTDEV_SANDBOX_DIR = path.join(work, "sandboxes");
process.env.WEBNESTDEV_PREVIEW_CACHE_DIR = path.join(work, "preview-cache");
process.env.WEBNESTDEV_PREVIEW_CACHE_HOST_DIR = path.join(work, "preview-cache");
process.env.WEBNESTDEV_PREVIEW_CACHE = "1";
process.env.WEBNESTDEV_STORAGE = "json";
delete process.env.PLATFORM_S3_ENDPOINT;
delete process.env.PLATFORM_S3_BUCKET;
delete process.env.PLATFORM_S3_ACCESS_KEY_ID;
delete process.env.PLATFORM_S3_SECRET_ACCESS_KEY;

const { archiveProject, ensureProjectWorkspace, projectArchiveInfo, restoreProject, startProjectRestore, unsafeArchiveEntry } = await import("./project-archive.js");
const { sandboxRootPath } = await import("../sandbox/config.js");
const { clearArchiveRecord, readArchiveRecord } = await import("./project-archive-state.js");
const { cancelProjectRestore, projectRestoreJob, restoreJobActive } = await import("./restore-jobs.js");
const { dependencyCacheMarkerPath, ensureDependencyCacheLocal } = await import("../preview/dependency-cache.js");

after(async () => {
  await rm(work, { recursive: true, force: true });
});

function memoryStore(): ObjectStore & { objects: Map<string, Buffer> } {
  const objects = new Map<string, Buffer>();
  return {
    prefix: "test",
    objects,
    async putFile(key, filePath) {
      const data = await readFile(filePath);
      objects.set(key, data);
      return data.length;
    },
    async getToFile(key, filePath, options) {
      const data = objects.get(key);
      if (!data) return false;
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, data);
      options?.onProgress?.(data.length, data.length);
      return true;
    },
    async head(key) {
      const data = objects.get(key);
      return data ? { size: data.length } : null;
    },
    async remove(key) {
      objects.delete(key);
    },
    async removePrefix(prefix) {
      let removed = 0;
      for (const key of [...objects.keys()]) {
        if (key.startsWith(prefix)) {
          objects.delete(key);
          removed++;
        }
      }
      return removed;
    },
  };
}

/** Задание восстановления выполняется в фоне: тест ждёт его завершения, а не спит фиксированно. */
async function waitRestore(projectId: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = projectRestoreJob(projectId);
    if (job && !restoreJobActive(job)) return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error("восстановление не завершилось за " + timeoutMs + " мс");
}

async function projectWithFiles() {
  const projectId = randomUUID();
  const root = sandboxRootPath(projectId);
  await mkdir(path.join(root, "src"), { recursive: true });
  await mkdir(path.join(root, "uploads"), { recursive: true });
  await writeFile(path.join(root, "src", "index.ts"), "export const answer = 42;\n");
  await writeFile(path.join(root, "uploads", "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(path.join(root, "package.json"), "{\"name\":\"demo\"}\n");
  return { projectId, userId: "user-" + projectId, root };
}

test("архив уезжает в хранилище, локальная папка освобождается, квота знает размер", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  const store = memoryStore();

  const result = await archiveProject(projectId, userId, { store });
  assert.equal(result.alreadyArchived, false);
  assert.ok(result.bytes > 0);

  await assert.rejects(() => stat(root), /ENOENT/);
  const record = await readArchiveRecord(projectId);
  assert.equal(record?.key, "test/projects/" + userId + "/" + projectId + "/workspace.tar.gz");
  assert.equal(record?.bytes, result.bytes);
  assert.equal(store.objects.get(record!.key)!.length, result.bytes);

  // Повторная архивация не делает второй объект.
  const again = await archiveProject(projectId, userId, { store });
  assert.equal(again.alreadyArchived, true);
  assert.equal(store.objects.size, 1);
});

test("успешная архивация удаляет локальный кэш зависимостей, сбой загрузки его оставляет", async () => {
  const { projectId, userId } = await projectWithFiles();
  const cacheDir = await ensureDependencyCacheLocal(projectId);
  await writeFile(dependencyCacheMarkerPath(projectId), "hash", "utf8");

  const broken: ObjectStore = {
    ...memoryStore(),
    async putFile() {
      throw new Error("socket hang up");
    },
  };
  await assert.rejects(() => archiveProject(projectId, userId, { store: broken }), /socket hang up/);
  assert.ok((await stat(cacheDir)).isDirectory(), "при сбое загрузки кэш остаётся");

  await archiveProject(projectId, userId, { store: memoryStore() });
  assert.equal(await stat(cacheDir).catch(() => null), null, "после архивации кэш проекта удалён");
});

test("ошибка удаления кэша не отменяет архивацию", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  const store = memoryStore();
  const result = await archiveProject(projectId, userId, {
    store,
    removeDependencyCache: async () => {
      throw new Error("EBUSY: каталог занят");
    },
  });
  assert.equal(result.alreadyArchived, false);
  await assert.rejects(() => stat(root), /ENOENT/);
  assert.ok(store.objects.get(result.key));
  assert.ok(await readArchiveRecord(projectId));
});

test("в архив не едут node_modules, кеши сборки и снимки, а исходники и dist остаются", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  for (const dir of ["node_modules/.vite", "node_modules/.cache", ".next/cache", ".turbo", "coverage", ".webnestdev/screenshots", "dist"]) {
    await mkdir(path.join(root, dir), { recursive: true });
  }
  await writeFile(path.join(root, "node_modules", ".vite", "deps.js"), "prebundled\n");
  await writeFile(path.join(root, "node_modules", ".cache", "babel.json"), "{}\n");
  await writeFile(path.join(root, ".next", "cache", "webpack.pack"), "cache\n");
  await writeFile(path.join(root, ".turbo", "turbo.log"), "log\n");
  await writeFile(path.join(root, "coverage", "lcov.info"), "TN:\n");
  await writeFile(path.join(root, ".webnestdev", "screenshots", "home.png"), "png\n");
  await writeFile(path.join(root, ".webnestdev", "notes-1.md"), "- решили: синий фон\n");
  await writeFile(path.join(root, "tsconfig.tsbuildinfo"), "{}\n");
  await writeFile(path.join(root, "dist", "index.html"), "<html></html>\n");
  await writeFile(path.join(root, "node_modules", "react.js"), "module.exports = {};\n");

  const store = memoryStore();
  const archived = await archiveProject(projectId, userId, { store });
  const file = path.join(work, "excludes-" + projectId + ".tar.gz");
  await writeFile(file, store.objects.get(archived.key)!);
  const entries = execFileSync("tar", ["-tzf", file], { encoding: "utf8" }).split("\n");
  await rm(file, { force: true });

  const has = (suffix: string) => entries.some(entry => entry === "./" + suffix || entry.startsWith("./" + suffix + "/"));
  for (const gone of ["node_modules", ".next/cache", ".turbo", "coverage", ".webnestdev/screenshots", "tsconfig.tsbuildinfo"]) {
    assert.equal(has(gone), false, "в архиве не должно быть " + gone);
  }
  for (const kept of ["src/index.ts", "package.json", "dist/index.html", ".webnestdev/notes-1.md"]) {
    assert.equal(has(kept), true, "в архиве должен остаться " + kept);
  }
});

test("первое обращение запускает восстановление в фоне и возвращает проект на диск", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  const store = memoryStore();
  const archived = await archiveProject(projectId, userId, { store });

  // Запрос больше не держится до конца распаковки: он отдаёт понятный код, а работу делает задание.
  await assert.rejects(
    () => ensureProjectWorkspace(projectId, userId, { store }),
    (error: unknown) => (error as { code?: string }).code === "PROJECT_RESTORING",
  );
  const job = await waitRestore(projectId);
  assert.equal(job.state, "done");
  assert.equal(job.bytesTotal, archived.bytes);
  assert.equal(job.bytesDone, archived.bytes);
  assert.equal(await readFile(path.join(root, "src", "index.ts"), "utf8"), "export const answer = 42;\n");
  assert.deepEqual([...await readFile(path.join(root, "uploads", "logo.png"))], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal(await readArchiveRecord(projectId), null);
  assert.equal(await projectArchiveInfo(projectId), null);

  // Второй вызов — быстрый путь: архива нет, ничего не происходит.
  assert.equal(await ensureProjectWorkspace(projectId, userId, { store }), false);
  assert.equal(await restoreProject(projectId, userId, { store }), false);

  const entries = await readdir(root);
  assert.ok(entries.includes("src"));
});

test("прерванная операция не теряет проект: живая отметка и остатки папки восстанавливаются", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  const store = memoryStore();
  await archiveProject(projectId, userId, { store });

  // Оборванное удаление после архивации (или оборванная распаковка): на диске остались только
  // node_modules и .git, отметка архива — на месте. Раньше такой каталог считался целой копией,
  // отметка удалялась, и исходники уже никогда не возвращались.
  await mkdir(path.join(root, "node_modules", "dep"), { recursive: true });
  await mkdir(path.join(root, ".git"), { recursive: true });
  await writeFile(path.join(root, "node_modules", "dep", "index.js"), "module.exports = 1;\n");
  await writeFile(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");

  await assert.rejects(
    () => ensureProjectWorkspace(projectId, userId, { store }),
    (error: unknown) => (error as { code?: string }).code === "PROJECT_RESTORING",
  );
  assert.equal((await waitRestore(projectId)).state, "done");
  assert.equal(await readFile(path.join(root, "src", "index.ts"), "utf8"), "export const answer = 42;\n");
  assert.equal(await readArchiveRecord(projectId), null);
  // Сторожащий каталог распаковки не остаётся рядом с проектом.
  const siblings = await readdir(path.dirname(root));
  assert.deepEqual(siblings.filter(name => name.startsWith(".restore-")), []);
  // Непустая прежняя папка не удалена, а отложена рядом: если на диске была более свежая
  // работа, чем объект в бакете, её можно вернуть.
  const backup = path.join(path.dirname(root), ".project-backup-" + projectId.replace(/[^A-Za-z0-9_-]/g, "_"));
  assert.equal(await readFile(path.join(backup, ".git", "HEAD"), "utf8"), "ref: refs/heads/main\n");
  assert.equal(await readFile(path.join(backup, "node_modules", "dep", "index.js"), "utf8"), "module.exports = 1;\n");
});

test("неудачная распаковка не трогает рабочую папку и оставляет отметку архива", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  const store = memoryStore();
  await archiveProject(projectId, userId, { store });
  // Объект испорчен: tar не сможет его распаковать.
  for (const key of store.objects.keys()) store.objects.set(key, Buffer.from("not a tarball"));

  await assert.rejects(
    () => ensureProjectWorkspace(projectId, userId, { store }),
    (error: unknown) => (error as { code?: string }).code === "PROJECT_RESTORING",
  );
  const failed = await waitRestore(projectId);
  assert.equal(failed.state, "failed");
  assert.ok(failed.error, "причина записана в задание");
  assert.ok(await readArchiveRecord(projectId), "отметка остаётся, чтобы распаковка повторилась");
  // Пока причина известна, доступ не начинает новое скачивание на каждом запросе.
  await assert.rejects(
    () => ensureProjectWorkspace(projectId, userId, { store }),
    (error: unknown) => (error as { code?: string }).code === "RESTORE_FAILED",
  );
  // Кнопка «Повторить» в панели — это явный новый заход, а не ожидание протухания ошибки.
  const retry = await startProjectRestore(projectId, userId, { store });
  assert.ok(retry);
  assert.notEqual(retry!.id, failed.id);
  assert.equal((await waitRestore(projectId)).state, "failed");
  assert.deepEqual(
    (await readdir(path.dirname(root))).filter(name => name.startsWith(".restore-")),
    [],
    "сторожащий каталог убран",
  );
});

test("распаковка чужого архива и недопустимые пути отклоняются", async () => {
  assert.equal(unsafeArchiveEntry(["./src/index.ts", "./uploads/logo.png"]), null);
  assert.equal(unsafeArchiveEntry(["/etc/passwd"]), "/etc/passwd");
  assert.equal(unsafeArchiveEntry(["./src/../../etc/passwd"]), "./src/../../etc/passwd");

  const { projectId, userId, root } = await projectWithFiles();
  const store = memoryStore();
  await archiveProject(projectId, userId, { store });
  await assert.rejects(() => restoreProject(projectId, "someone-else", { store }), /Проект не найден/);
  await assert.rejects(() => stat(root), /ENOENT/);
});

test("без настроенного бакета архивация говорит об этом прямо", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  await assert.rejects(() => archiveProject(projectId, userId), /Объектное хранилище не настроено/);
  assert.ok((await stat(root)).isDirectory());
});

test("хранилище не подтвердило размер: локальная папка, отметка и кэш не трогаются", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  const cacheDir = await ensureDependencyCacheLocal(projectId);
  await writeFile(dependencyCacheMarkerPath(projectId), "hash", "utf8");
  const store = memoryStore();
  const unconfirmed: ObjectStore = {
    ...store,
    async head() {
      return null;
    },
  };

  await assert.rejects(
    () => archiveProject(projectId, userId, { store: unconfirmed }),
    /приняло архив не целиком/,
  );
  assert.ok((await stat(root)).isDirectory(), "рабочая папка осталась на диске");
  assert.equal(await readArchiveRecord(projectId), null, "отметка архива не появилась");
  assert.ok((await stat(cacheDir)).isDirectory(), "кэш зависимостей остался на диске");
});

test("обрыв загрузки в хранилище: рабочая папка цела, отметки нет, повтор проходит", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  const store = memoryStore();
  const broken: ObjectStore = {
    ...store,
    async putFile() {
      throw new Error("socket hang up");
    },
  };

  await assert.rejects(() => archiveProject(projectId, userId, { store: broken }), /socket hang up/);
  // Именно это и проверяем: проект не «полуархивирован» — файлы на месте, отметки нет,
  // значит следующая попытка снова увидит проект целиком, а не пустую папку.
  assert.ok((await stat(root)).isDirectory(), "рабочая папка осталась на диске");
  assert.equal(await readFile(path.join(root, "package.json"), "utf8"), "{\"name\":\"demo\"}\n");
  assert.equal(await readArchiveRecord(projectId), null, "отметка архива не появилась");
  assert.equal(store.objects.size, 0, "объект в бакете не появился");
  // Временный tar не остаётся валяться в каталоге этой реплики.
  assert.deepEqual(await readdir(path.join(work, "data", "tmp", "local")).catch(() => []), []);

  // Повторная попытка после восстановления связи проходит обычным путём.
  assert.equal((await archiveProject(projectId, userId, { store })).alreadyArchived, false);
});

test("объект в бакете пропал: проект не превращается в пустую папку", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  const store = memoryStore();
  await archiveProject(projectId, userId, { store });
  // Так выглядит удалённый lifecycle-правилом или чужим ключом объект: отметка есть, файла нет.
  for (const key of store.objects.keys()) store.objects.delete(key);

  await assert.rejects(
    () => ensureProjectWorkspace(projectId, userId, { store }),
    (error: unknown) => (error as { code?: string }).code === "PROJECT_RESTORING",
  );
  const failed = await waitRestore(projectId);
  assert.equal(failed.state, "failed");
  assert.match(failed.error ?? "", /не найден в объектном хранилище/);
  assert.ok(await readArchiveRecord(projectId), "отметка не удалена — иначе архив уже не найти");
  await assert.rejects(() => stat(root), /ENOENT/, "пустой рабочей папки не появилось");
});

test("хранилище недоступно при восстановлении: отметка цела, пустой папки не появилось", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  const store = memoryStore();
  await archiveProject(projectId, userId, { store });
  const down: ObjectStore = {
    ...store,
    async getToFile() {
      throw new Error("503 Service Unavailable");
    },
  };

  await assert.rejects(
    () => ensureProjectWorkspace(projectId, userId, { store: down }),
    (error: unknown) => (error as { code?: string }).code === "PROJECT_RESTORING",
  );
  const failed = await waitRestore(projectId);
  assert.equal(failed.state, "failed");
  assert.match(failed.error ?? "", /503/);
  // Ничего не удалено и не создано: проект по-прежнему только в бакете, отметка — на месте.
  assert.ok(await readArchiveRecord(projectId), "отметка остаётся, пока проект не вернулся");
  await assert.rejects(() => stat(root), /ENOENT/, "пустая рабочая папка не создана");
  assert.deepEqual(
    (await readdir(path.dirname(root))).filter(name => name.startsWith(".restore-")),
    [],
    "сторожащий каталог распаковки не остался",
  );

  // Хранилище вернулось — повторное восстановление проходит.
  assert.ok(await startProjectRestore(projectId, userId, { store }));
  assert.equal((await waitRestore(projectId)).state, "done");
  assert.equal(await readFile(path.join(root, "src", "index.ts"), "utf8"), "export const answer = 42;\n");
});

test("потерянная отметка восстанавливается по объекту в бакете", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  const store = memoryStore();
  const archived = await archiveProject(projectId, userId, { store });

  // Так выглядит потеря тома или переезд базы без строки: объекта в бакете есть, отметки нет.
  await clearArchiveRecord(projectId);
  assert.equal(await readArchiveRecord(projectId), null);

  const recovered = await projectArchiveInfo(projectId, userId, { store });
  assert.ok(recovered);
  assert.equal(recovered!.key, "test/projects/" + userId + "/" + projectId + "/workspace.tar.gz");
  assert.equal(recovered!.bytes, archived.bytes);
  assert.deepEqual(await readArchiveRecord(projectId), recovered);

  // Восстановленная отметка возвращает проект на диск тем же путём, что и обычная.
  await assert.rejects(
    () => ensureProjectWorkspace(projectId, userId, { store }),
    (error: unknown) => (error as { code?: string }).code === "PROJECT_RESTORING",
  );
  assert.equal((await waitRestore(projectId)).state, "done");
  assert.equal(await readFile(path.join(root, "src", "index.ts"), "utf8"), "export const answer = 42;\n");
  assert.equal(await readArchiveRecord(projectId), null);
});

test("ensure отвечает сразу, пока архив ещё скачивается", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  const store = memoryStore();
  await archiveProject(projectId, userId, { store });
  // Скачивание держим на воротах: пока они закрыты, запрос обязан уже ответить.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const slow: ObjectStore = {
    ...store,
    async getToFile(key, filePath, options) {
      await gate;
      return store.getToFile(key, filePath, options);
    },
  };

  const started = Date.now();
  await assert.rejects(
    () => ensureProjectWorkspace(projectId, userId, { store: slow }),
    (error: unknown) => (error as { code?: string }).code === "PROJECT_RESTORING",
  );
  assert.ok(Date.now() - started < 1000, "запрос не ждёт скачивание");
  // Задание действительно идёт, а не потерялось.
  const running = projectRestoreJob(projectId);
  assert.ok(running && restoreJobActive(running), "восстановление в работе");

  release();
  const job = await waitRestore(projectId);
  assert.equal(job.state, "done");
  assert.equal(await readFile(path.join(root, "src", "index.ts"), "utf8"), "export const answer = 42;\n");
  assert.equal(await readArchiveRecord(projectId), null);
});

test("удаление во время скачивания отменяет распаковку", async () => {
  const { projectId, userId, root } = await projectWithFiles();
  const store = memoryStore();
  await archiveProject(projectId, userId, { store });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const slow: ObjectStore = {
    ...store,
    async getToFile(key, filePath, options) {
      await gate;
      return store.getToFile(key, filePath, options);
    },
  };

  assert.ok(await startProjectRestore(projectId, userId, { store: slow }));
  cancelProjectRestore(projectId);
  release();
  const failed = await waitRestore(projectId);
  assert.equal(failed.state, "failed");
  assert.match(failed.error ?? "", /отменено/);
  // Каталог удалённого проекта не вернулся на диск, а отметка осталась: архив не потерян.
  await assert.rejects(() => stat(root), /ENOENT/);
  assert.ok(await readArchiveRecord(projectId));
});

test("живая папка важнее объекта в бакете: проект не считается архивным", async () => {
  const { projectId, userId } = await projectWithFiles();
  const store = memoryStore();
  // Объект с детерминированным ключом существует, но рабочая папка на месте.
  store.objects.set("test/projects/" + userId + "/" + projectId + "/workspace.tar.gz", Buffer.from("старый архив"));

  assert.equal(await projectArchiveInfo(projectId, userId, { store }), null);
  assert.equal(await readArchiveRecord(projectId), null);
});
