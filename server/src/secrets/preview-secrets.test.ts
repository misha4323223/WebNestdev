import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SandboxConfig } from "../sandbox/sandbox-types.js";

const dataRoot = await mkdtemp(path.join(tmpdir(), "wnd-preview-secrets-data-"));
const sandboxRoot = path.join(dataRoot, "sandboxes");
process.env.WEBNESTDEV_DATA_DIR = dataRoot;
process.env.WEBNESTDEV_SANDBOX_DIR = sandboxRoot;
// CA клиентской базы на тестовой машине не установлен: тесты с TLS задают его сами.
process.env.CLIENT_DB_CA_FILE = path.join(dataRoot, "missing-ca.crt");

const { saveProjectSecrets } = await import("./project-secrets.js");
const { previewSecretMounts, clearAllPreviewSecrets, clearPreviewSecrets } = await import("./preview-secrets.js");


function config(projectId: string): SandboxConfig {
  return {
    projectId,
    root: path.join(sandboxRoot, projectId),
    hostRoot: path.join(sandboxRoot, projectId),
    memoryMb: 256,
    cpuLimit: 1,
    timeoutMs: 1000,
  };
}

test("секреты монтируются в предпросмотр read-only и лежат вне проекта", async () => {
  const projectId = "preview-one";
  const sandbox = config(projectId);
  await mkdir(sandbox.root, { recursive: true });
  await saveProjectSecrets(projectId, sandbox.root, { TOKEN: "secret-value", MULTILINE: "a\nb" });

  const mounts = await previewSecretMounts(sandbox);
  try {
    assert.equal(mounts.mounts.length, 2);
    assert.equal(mounts.mounts[0], "-v");
    const [source, target] = mounts.mounts[1].split(":/workspace/");
    assert.equal(target, ".env.local:ro");
    assert.ok(!source.startsWith(sandbox.root), "временный файл не должен лежать в проекте");
    const content = await readFile(source, "utf8");
    assert.match(content, /TOKEN=secret-value/);
    assert.match(content, /MULTILINE="a\\nb"/);
    // Цель bind-mount должна существовать файлом: Docker не создаёт её за нас.
    assert.equal(await readFile(path.join(sandbox.root, ".env.local"), "utf8"), "");
  } finally {
    await mounts.cleanup();
  }
  await assert.rejects(() => readFile(path.join(sandboxRoot, ".secret-runtime", projectId, ".env.local")), /ENOENT/);
});

test("дополнительные env-файлы монтируются по своим путям", async () => {
  const projectId = "preview-many";
  const sandbox = config(projectId);
  await mkdir(sandbox.root, { recursive: true });
  await saveProjectSecrets(projectId, sandbox.root, { LOCAL: "1" }, ".env.local");
  await saveProjectSecrets(projectId, sandbox.root, { PROD: "2" }, ".env.production");

  const mounts = await previewSecretMounts(sandbox);
  try {
    const targets = mounts.mounts.filter((value, index) => index % 2 === 1).map(value => value.slice(value.indexOf(":/workspace/")));
    assert.deepEqual(targets.sort(), [":/workspace/.env.local:ro", ":/workspace/.env.production:ro"].sort());
    assert.equal(await readFile(path.join(sandbox.root, ".env.local"), "utf8"), "");
    assert.equal(await readFile(path.join(sandbox.root, ".env.production"), "utf8"), "");
  } finally {
    await mounts.cleanup();
  }
});

test("без секретов предпросмотр не монтирует ничего и убирает старый файл", async () => {
  const projectId = "preview-empty";
  const sandbox = config(projectId);
  await mkdir(sandbox.root, { recursive: true });
  const staleDir = path.join(sandboxRoot, ".secret-runtime", projectId);
  await mkdir(staleDir, { recursive: true });
  await writeFile(path.join(staleDir, ".env.local"), "OLD=1\n");

  const mounts = await previewSecretMounts(sandbox);
  assert.deepEqual(mounts.mounts, []);
  await assert.rejects(() => readFile(path.join(staleDir, ".env.local")), /ENOENT/);
});

test("каталог на месте временного env-файла заменяется файлом", async () => {
  const projectId = "preview-dir-target";
  const sandbox = config(projectId);
  await mkdir(sandbox.root, { recursive: true });
  await saveProjectSecrets(projectId, sandbox.root, { TOKEN: "value" });
  const target = path.join(sandboxRoot, ".secret-runtime", projectId, ".env.local");
  // Docker создаёт отсутствующий source bind-mount каталогом; такой каталог не должен
  // навсегда блокировать монтирование секретов.
  await mkdir(target, { recursive: true });

  const mounts = await previewSecretMounts(sandbox);
  try {
    assert.equal(mounts.mounts.length, 2);
    assert.equal(await readFile(target, "utf8"), "TOKEN=value\n", "на месте каталога должен быть файл с секретами");
  } finally {
    await mounts.cleanup();
  }
});

test("два одновременных запуска не удаляют файлы друг у друга", async () => {
  const projectId = "preview-concurrent";
  const sandbox = config(projectId);
  await mkdir(sandbox.root, { recursive: true });
  await saveProjectSecrets(projectId, sandbox.root, { TOKEN: "value" });
  const target = path.join(sandboxRoot, ".secret-runtime", projectId, ".env.local");

  // Так выглядят установка зависимостей и старт предпросмотра одного проекта: оба готовят
  // файл до `docker run` и ждут место в лимите контейнеров.
  const first = await previewSecretMounts(sandbox);
  const second = await previewSecretMounts(sandbox);
  await first.cleanup();
  assert.equal(await readFile(target, "utf8"), "TOKEN=value\n", "второй запуск ещё держит файл смонтированным");
  // Остановка предпросмотра тоже не должна выдёргивать source у идущего запуска.
  await clearPreviewSecrets(projectId);
  assert.equal(await readFile(target, "utf8"), "TOKEN=value\n");

  await second.cleanup();
  await assert.rejects(() => readFile(target), /ENOENT/, "последний запуск убирает каталог");
});

test("CA клиентской базы монтируется вместе с секретами и убирается после остановки", async () => {
  const ca = path.join(dataRoot, "pg-ca.crt");
  await writeFile(ca, "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n");
  process.env.CLIENT_DB_CA_FILE = ca;
  const projectId = "preview-ca";
  const sandbox = config(projectId);
  await mkdir(sandbox.root, { recursive: true });
  await saveProjectSecrets(projectId, sandbox.root, { TOKEN: "value" });
  const mounts = await previewSecretMounts(sandbox);
  try {
    const targets = mounts.mounts.filter((value, index) => index % 2 === 1);
    assert.ok(
      targets.some(value => value.endsWith(":/workspace/.webnestdev-db-ca.crt:ro")),
      "CA должен быть смонтирован в контейнер проекта",
    );
    assert.equal(await readFile(path.join(sandbox.root, ".webnestdev-db-ca.crt"), "utf8"), "");
  } finally {
    process.env.CLIENT_DB_CA_FILE = path.join(dataRoot, "missing-ca.crt");
    await mounts.cleanup();
  }
  await assert.rejects(() => readFile(path.join(sandbox.root, ".webnestdev-db-ca.crt")), /ENOENT/);
});

test("EACCES на удалении секретов не валит установку зависимостей", async () => {
  if (process.getuid?.() === 0) return; // root обходит запрет записи в каталог
  const id = "preview-locked";
  const dir = path.join(sandboxRoot, ".secret-runtime", id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, ".env.local"), "A=1\n");
  const parent = path.join(sandboxRoot, ".secret-runtime");
  await chmod(parent, 0o500);
  try {
    await clearPreviewSecrets(id);
  } finally {
    await chmod(parent, 0o755);
  }
  assert.ok((await stat(dir)).isDirectory(), "каталог остался на месте и не уронил вызывающего");
});

test("очистка убирает все временные файлы", async () => {
  const id = "preview-all";
  const dir = path.join(sandboxRoot, ".secret-runtime", id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, ".env.local"), "A=1\n");
  await clearPreviewSecrets(id);
  await assert.rejects(() => readFile(path.join(dir, ".env.local")), /ENOENT/);

  const other = path.join(sandboxRoot, ".secret-runtime", "other");
  await mkdir(other, { recursive: true });
  await writeFile(path.join(other, ".env.local"), "B=1\n");
  await clearAllPreviewSecrets();
  await assert.rejects(() => readFile(path.join(other, ".env.local")), /ENOENT/);
});
