import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { crc32 } from "node:zlib";
import type { FunctionReleaseManifest } from "../build.js";
import { cloudMemoryMb, cloudExecutionTimeout, cloudReleaseTag } from "./deploy.js";
import { cloudPackageObjectKey, createCloudPackage, CloudPackageError } from "./package.js";

function readZip(buffer: Buffer) {
  const endOffset = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(endOffset > 0, "нет конца центрального каталога ZIP");
  const count = buffer.readUInt16LE(endOffset + 10);
  let offset = buffer.readUInt32LE(endOffset + 16);
  const files = new Map<string, Buffer>();
  for (let index = 0; index < count; index += 1) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50);
    const method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    assert.equal(method, 0, "ожидается ZIP без сжатия");
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = buffer.subarray(dataStart, dataStart + size);
    assert.equal(crc32(data) >>> 0, crc, "CRC файла " + name);
    files.set(name, data);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

const manifest: FunctionReleaseManifest = {
  version: 1,
  runtime: "node",
  bytes: 30,
  functions: [{
    name: "hello", path: "/api/hello", methods: ["GET"], handler: "node:functions/hello.ts#handler",
    file: "index.mjs", bytes: 20, sha256: "a", timeoutMs: 5000, memoryMb: 256,
  }],
  jobs: [{ name: "nightly", handler: "node:jobs/nightly.ts#handler", file: "index.mjs", bytes: 10, sha256: "b", timeoutMs: 30_000, memoryMb: 256 }],
};

test("пакет содержит router, package.json, manifest.json и бандлы функций и заданий", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "wnd-package-test-"));
  try {
    await mkdir(path.join(dir, "hello"), { recursive: true });
    await mkdir(path.join(dir, "nightly"), { recursive: true });
    await writeFile(path.join(dir, "hello", "index.mjs"), "export const handler = async () => 'hello';\n");
    await writeFile(path.join(dir, "nightly", "index.mjs"), "export const handler = async () => 'job';\n");

    const pkg = await createCloudPackage({ functionsDir: dir, manifest });
    assert.equal(pkg.sha256, createHash("sha256").update(pkg.zip).digest("hex"));
    const files = readZip(pkg.zip);
    assert.deepEqual([...files.keys()].sort(), [
      "functions/hello/index.mjs",
      "index.js",
      "jobs/nightly/index.mjs",
      "manifest.json",
      "package.json",
    ]);
    assert.deepEqual(JSON.parse(files.get("package.json")!.toString("utf8")), {
      name: "webnestdev-site-functions", private: true, type: "module",
    });
    assert.equal(JSON.parse(files.get("manifest.json")!.toString("utf8")).functions[0].name, "hello");
    assert.ok(files.get("index.js")!.toString("utf8").includes("export async function handler"));
    assert.ok(files.get("functions/hello/index.mjs")!.toString("utf8").includes("hello"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("без собранного бандла пакет не собирается", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "wnd-package-test-"));
  try {
    await assert.rejects(() => createCloudPackage({ functionsDir: dir, manifest }), CloudPackageError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ключ объекта пакета и тег релиза", () => {
  assert.equal(
    cloudPackageObjectKey("webnestdev/functions-packages", "site-1", "rel-1"),
    "webnestdev/functions-packages/site-1/rel-1.zip",
  );
  assert.equal(cloudPackageObjectKey("/prefix/", "site-1", "rel-1"), "prefix/site-1/rel-1.zip");
  assert.equal(cloudReleaseTag("ABCDEF01-2345"), "r-abcdef01-2345");
});

test("память версии округляется до 128 МиБ, таймаут — максимум релиза плюс запас", () => {
  assert.equal(cloudMemoryMb(100), 128);
  assert.equal(cloudMemoryMb(200), 256);
  assert.equal(cloudMemoryMb(256), 256);
  assert.equal(cloudMemoryMb(2000), 1024);
  const timeout = cloudExecutionTimeout(manifest);
  assert.equal(timeout.seconds, 35);
  assert.equal(timeout.text, "35s");
  assert.equal(timeout.timeoutMs, 35_000);
});
