import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SandboxConfig } from "../../sandbox/sandbox-types.js";

const dataRoot = await mkdtemp(path.join(tmpdir(), "wnd-client-db-ca-"));
const sandboxRoot = path.join(dataRoot, "sandboxes");
process.env.WEBNESTDEV_DATA_DIR = dataRoot;
process.env.WEBNESTDEV_SANDBOX_DIR = sandboxRoot;
const missingCa = path.join(dataRoot, "missing-ca.crt");
process.env.CLIENT_DB_CA_FILE = missingCa;

const { clearAllClientDatabaseCa, clientDatabaseCaMount } = await import("./runtime-ca.js");
const { CLIENT_DB_CA_CONTAINER_PATH } = await import("./config.js");

const PEM = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";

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

test("без CA монтировать нечего", async () => {
  const mounts = await clientDatabaseCaMount(config("ca-none"));
  assert.deepEqual(mounts.mounts, []);
  await mounts.cleanup();
});

test("CA монтируется read-only, в проекте остаётся только пустая точка", async () => {
  const ca = path.join(dataRoot, "pg-ca.crt");
  await writeFile(ca, PEM);
  process.env.CLIENT_DB_CA_FILE = ca;
  const sandbox = config("ca-one");
  await mkdir(sandbox.root, { recursive: true });

  const mounts = await clientDatabaseCaMount(sandbox, { CLIENT_DB_CA_FILE: ca });
  try {
    assert.equal(mounts.mounts.length, 2);
    assert.equal(mounts.mounts[0], "-v");
    const [source, target, mode] = mounts.mounts[1].split(":");
    assert.equal(target, CLIENT_DB_CA_CONTAINER_PATH);
    assert.equal(mode, "ro");
    // Источник живёт вне проекта: рабочая область не хранит копию CA.
    assert.ok(source && !source.startsWith(sandbox.root), "CA не должен лежать в проекте");
    assert.equal(await readFile(source, "utf8"), PEM);
    assert.equal(await readFile(path.join(sandbox.root, ".webnestdev-db-ca.crt"), "utf8"), "");
  } finally {
    process.env.CLIENT_DB_CA_FILE = missingCa;
    await mounts.cleanup();
  }
  await assert.rejects(
    () => readFile(path.join(sandbox.root, ".webnestdev-db-ca.crt")),
    /ENOENT/,
    "точка монтирования удаляется после остановки",
  );
});

test("два одновременных запуска не удаляют источник друг у друга", async () => {
  const ca = path.join(dataRoot, "pg-ca-concurrent.crt");
  await writeFile(ca, PEM);
  const sandbox = config("ca-concurrent");
  await mkdir(sandbox.root, { recursive: true });
  const first = await clientDatabaseCaMount(sandbox, { CLIENT_DB_CA_FILE: ca });
  const second = await clientDatabaseCaMount(sandbox, { CLIENT_DB_CA_FILE: ca });
  const source = first.mounts[1]?.split(":")[0] ?? "";
  await first.cleanup();
  assert.equal(await readFile(source, "utf8"), PEM, "второй запуск ещё держит файл смонтированным");
  await second.cleanup();
  await assert.rejects(() => readFile(source), /ENOENT/, "последний запуск убирает каталог");
});

test("файл с содержимым в проекте не перекрывается молча", async () => {
  const ca = path.join(dataRoot, "pg-ca-conflict.crt");
  await writeFile(ca, PEM);
  const sandbox = config("ca-conflict");
  await mkdir(sandbox.root, { recursive: true });
  await writeFile(path.join(sandbox.root, ".webnestdev-db-ca.crt"), "PROJECT=1\n");
  await assert.rejects(
    () => clientDatabaseCaMount(sandbox, { CLIENT_DB_CA_FILE: ca }),
    /с содержимым/,
  );
});

test("функции получают CA без точки монтирования в каталоге проекта", async () => {
  const ca = path.join(dataRoot, "pg-ca-fn.crt");
  await writeFile(ca, PEM);
  const projectRoot = path.join(sandboxRoot, "ca-fn");
  const mounts = await clientDatabaseCaMount(
    { projectId: "ca-fn", root: projectRoot },
    { CLIENT_DB_CA_FILE: ca },
    { placeholder: false },
  );
  const source = mounts.mounts[1]?.split(":")[0] ?? "";
  try {
    assert.equal(mounts.mounts.length, 2);
    assert.equal(await readFile(source, "utf8"), PEM);
    await assert.rejects(
      () => readFile(path.join(projectRoot, ".webnestdev-db-ca.crt")),
      /ENOENT/,
      "в проекте не появляется лишний файл",
    );
  } finally {
    await mounts.cleanup();
  }
  await assert.rejects(() => readFile(source), /ENOENT/);
});

test("после падения сервера временные CA убираются", async () => {
  const ca = path.join(dataRoot, "pg-ca-clear.crt");
  await writeFile(ca, PEM);
  const sandbox = config("ca-clear");
  await mkdir(sandbox.root, { recursive: true });
  const mounts = await clientDatabaseCaMount(sandbox, { CLIENT_DB_CA_FILE: ca });
  const source = mounts.mounts[1]?.split(":")[0] ?? "";
  await clearAllClientDatabaseCa();
  await assert.rejects(() => readFile(source), /ENOENT/);
  await mounts.cleanup();
});
