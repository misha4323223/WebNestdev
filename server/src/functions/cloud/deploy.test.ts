import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  getReleaseCloudDeployment,
  getSiteCloudFunction,
  setReleaseCloudDeployment,
  setSiteCloudFunction,
} from "../../hosting/cloud-deployments.js";
import type { FunctionReleaseManifest } from "../build.js";
import type { CloudFunctionsClient } from "./api.js";
import type { CloudFunctionsConfig } from "./config.js";
import { CLOUD_PACKAGE_INLINE_MAX_BYTES } from "./package.js";
import {
  deploySiteRelease,
  reconcileCloudDeployments,
  removeReleaseDeployment,
  removeSiteCloudFunction,
  type CloudDeployDeps,
} from "./deploy.js";

const config: CloudFunctionsConfig = {
  enabled: true,
  folderId: "b1g-folder",
  bucket: "bucket",
  prefix: "functions-packages",
  siteSlugs: [],
  fallbackLocal: true,
};

const manifest: FunctionReleaseManifest = {
  version: 1,
  runtime: "node",
  bytes: 30,
  functions: [{
    name: "hello", path: "/api/hello", methods: ["GET"], handler: "node:functions/hello.ts#handler",
    file: "index.mjs", bytes: 20, sha256: "a", timeoutMs: 5000, memoryMb: 200,
  }],
  jobs: [{ name: "nightly", handler: "node:jobs/nightly.ts#handler", file: "index.mjs", bytes: 10, sha256: "b", timeoutMs: 60_000, memoryMb: 256 }],
};

type Harness = {
  deps: CloudDeployDeps;
  calls: string[];
  stored: Map<string, number>;
  failOn: { step: string | null };
  versionCounter: number;
};

function harness(inlineMaxBytes = 0): Harness {
  const calls: string[] = [];
  const stored = new Map<string, number>();
  const failOn: { step: string | null } = { step: null };
  const state: Harness = { deps: null as unknown as CloudDeployDeps, calls, stored, failOn, versionCounter: 0 };
  const check = (step: string) => {
    calls.push(step);
    if (failOn.step === step) throw new Error("fake failure in " + step);
  };
  const functions: { id: string; name: string }[] = [];
  const client: CloudFunctionsClient = {
    listFunctions: async () => functions.map(item => ({ ...item })),
    createFunction: async input => {
      check("createFunction");
      const created = { id: "fn-" + input.name.replace("wnd-site-", ""), name: input.name };
      functions.push(created);
      return created;
    },
    createVersion: async input => {
      const source = input.content !== undefined ? "inline:" + input.content.length : input.package?.objectName;
      check("createVersion:" + input.runtime + ":" + input.memoryBytes + ":" + input.executionTimeout + ":" + source);
      state.versionCounter += 1;
      return { id: "ver-" + state.versionCounter };
    },
    setTag: async (versionId, tag) => {
      check("setTag:" + versionId + ":" + tag);
    },
    removeTag: async (versionId, tag) => {
      check("removeTag:" + versionId + ":" + tag);
    },
    deleteVersion: async versionId => {
      check("deleteVersion:" + versionId);
    },
    deleteFunction: async functionId => {
      check("deleteFunction:" + functionId);
    },
    invoke: async () => ({ status: 200, text: "", requestId: "" }),
  };
  const objects = {
    putFile: async (key: string, file: string) => {
      const size = (await stat(file)).size;
      calls.push("put:" + key);
      stored.set(key, size);
      return size;
    },
    head: async (key: string) => (stored.has(key) ? { size: stored.get(key)! } : null),
    remove: async (key: string) => {
      calls.push("remove:" + key);
      stored.delete(key);
    },
  };
  state.deps = {
    config,
    client,
    objects: objects as unknown as CloudDeployDeps["objects"],
    bucket: "bucket",
    objectKeyPrefix: "webnestdev/functions-packages",
    inlineMaxBytes,
  };
  return state;
}

async function withWorkspace(action: (functionsDir: string) => Promise<void>) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "wnd-deploy-data-"));
  const functionsDir = await mkdtemp(path.join(tmpdir(), "wnd-deploy-functions-"));
  const previous = process.env.WEBNESTDEV_DATA_DIR;
  process.env.WEBNESTDEV_DATA_DIR = dataDir;
  await mkdir(path.join(functionsDir, "hello"), { recursive: true });
  await mkdir(path.join(functionsDir, "nightly"), { recursive: true });
  await writeFile(path.join(functionsDir, "hello", "index.mjs"), "export const handler = async () => 'hi';\n");
  await writeFile(path.join(functionsDir, "nightly", "index.mjs"), "export const handler = async () => 'job';\n");
  try {
    await action(functionsDir);
  } finally {
    if (previous === undefined) delete process.env.WEBNESTDEV_DATA_DIR;
    else process.env.WEBNESTDEV_DATA_DIR = previous;
    await rm(dataDir, { recursive: true, force: true });
    await rm(functionsDir, { recursive: true, force: true });
  }
}

test("deploySiteRelease создаёт функцию, версию с тегом и пакет в бакете", async () => {
  await withWorkspace(async functionsDir => {
    const h = harness();
    const result = await deploySiteRelease({
      site: { siteId: "site-1", slug: "demo" }, releaseId: "rel-1", manifest, functionsDir,
    }, h.deps);
    assert.equal(result.status, "ready");
    assert.equal(result.functionId, "fn-site-1");
    assert.equal(result.versionId, "ver-1");
    assert.equal(result.versionTag, "r-rel-1");
    assert.equal(result.runtime, "nodejs22");
    assert.equal(result.memoryMb, 256, "200 МиБ округляются вверх до шага 128 МиБ");
    assert.equal(result.timeoutMs, 65_000, "максимум релиза 60 с плюс запас 5 с");
    assert.equal(result.packageBucket, "bucket");
    assert.equal(result.packageObject, "webnestdev/functions-packages/site-1/rel-1.zip");
    assert.equal(result.packageSha256.length, 64);
    assert.ok(h.stored.has(result.packageObject));

    assert.deepEqual(h.calls, [
      "createFunction",
      "put:webnestdev/functions-packages/site-1/rel-1.zip",
      "createVersion:nodejs22:268435456:65s:webnestdev/functions-packages/site-1/rel-1.zip",
      "setTag:ver-1:r-rel-1",
    ]);
    const record = await getReleaseCloudDeployment("rel-1");
    assert.equal(record?.status, "ready");
    assert.equal((await getSiteCloudFunction("site-1"))?.functionId, "fn-site-1");
  });
});

test("маленький пакет уходит версией в content, без загрузки в бакет", async () => {
  await withWorkspace(async functionsDir => {
    const h = harness(CLOUD_PACKAGE_INLINE_MAX_BYTES);
    const result = await deploySiteRelease({
      site: { siteId: "site-1", slug: "demo" }, releaseId: "rel-1", manifest, functionsDir,
    }, h.deps);
    assert.equal(result.status, "ready");
    assert.equal(result.packageBucket, "");
    assert.equal(result.packageObject, "");
    assert.equal(result.packageSha256.length, 64);
    assert.equal(h.stored.size, 0, "в бакет ничего не загружается");
    assert.equal(h.calls.length, 3);
    assert.equal(h.calls[0], "createFunction");
    assert.match(h.calls[1]!, /^createVersion:nodejs22:268435456:65s:inline:\d+$/);
    assert.equal(h.calls[2], "setTag:ver-1:r-rel-1");
    const record = await getReleaseCloudDeployment("rel-1");
    assert.equal(record?.status, "ready");
    assert.equal(record?.packageObject, "");
  });
});

test("повторная публикация использует ту же функцию сайта и новую версию", async () => {
  await withWorkspace(async functionsDir => {
    const h = harness();
    await deploySiteRelease({ site: { siteId: "site-1", slug: "demo" }, releaseId: "rel-1", manifest, functionsDir }, h.deps);
    await deploySiteRelease({ site: { siteId: "site-1", slug: "demo" }, releaseId: "rel-2", manifest, functionsDir }, h.deps);
    assert.equal(h.calls.filter(call => call === "createFunction").length, 1);
    assert.ok(h.calls.some(call => call === "setTag:ver-2:r-rel-2"));
    assert.equal((await getReleaseCloudDeployment("rel-1"))?.versionId, "ver-1");
    assert.equal((await getReleaseCloudDeployment("rel-2"))?.versionId, "ver-2");
  });
});

test("смена каталога: привязка на функцию не из текущего каталога заменяется новой функцией", async () => {
  await withWorkspace(async functionsDir => {
    const h = harness();
    await setSiteCloudFunction({ siteId: "site-1", functionId: "fn-old-folder", functionName: "wnd-site-site-1" });
    const result = await deploySiteRelease({
      site: { siteId: "site-1", slug: "demo" }, releaseId: "rel-1", manifest, functionsDir,
    }, h.deps);
    assert.equal(result.status, "ready");
    assert.equal(result.functionId, "fn-site-1");
    assert.ok(h.calls.includes("createFunction"));
    assert.equal((await getSiteCloudFunction("site-1"))?.functionId, "fn-site-1");
  });
});

test("ошибка тега убирает версию и пакет, а релиз помечается failed", async () => {
  await withWorkspace(async functionsDir => {
    const h = harness();
    h.failOn.step = "setTag:ver-1:r-rel-1";
    await assert.rejects(
      () => deploySiteRelease({ site: { siteId: "site-1", slug: "demo" }, releaseId: "rel-1", manifest, functionsDir }, h.deps),
      /Не удалось развернуть функцию в Yandex Cloud Functions/,
    );
    assert.ok(h.calls.includes("removeTag:ver-1:r-rel-1"));
    assert.ok(h.calls.includes("deleteVersion:ver-1"));
    assert.ok(h.calls.includes("remove:webnestdev/functions-packages/site-1/rel-1.zip"));
    const record = await getReleaseCloudDeployment("rel-1");
    assert.equal(record?.status, "failed");
    assert.ok(record?.error.includes("fake failure"));
    assert.equal(h.stored.size, 0);
  });
});

test("removeReleaseDeployment снимает тег, удаляет версию и пакет; повтор — не ошибка", async () => {
  await withWorkspace(async functionsDir => {
    const h = harness();
    await deploySiteRelease({ site: { siteId: "site-1", slug: "demo" }, releaseId: "rel-1", manifest, functionsDir }, h.deps);
    h.calls.length = 0;
    assert.deepEqual(await removeReleaseDeployment("rel-1", h.deps), { removed: true });
    assert.deepEqual(h.calls, [
      "removeTag:ver-1:r-rel-1",
      "deleteVersion:ver-1",
      "remove:webnestdev/functions-packages/site-1/rel-1.zip",
    ]);
    assert.equal(await getReleaseCloudDeployment("rel-1"), null);
    assert.deepEqual(await removeReleaseDeployment("rel-1", h.deps), { removed: false });
    assert.equal(h.calls.length, 3);
  });
});

test("removeSiteCloudFunction удаляет функцию сайта и все его привязки", async () => {
  await withWorkspace(async functionsDir => {
    const h = harness();
    await deploySiteRelease({ site: { siteId: "site-1", slug: "demo" }, releaseId: "rel-1", manifest, functionsDir }, h.deps);
    h.calls.length = 0;
    assert.equal(await removeSiteCloudFunction("site-1", h.deps), true);
    assert.deepEqual(h.calls, ["deleteFunction:fn-site-1"]);
    assert.equal(await getSiteCloudFunction("site-1"), null);
    assert.equal(await getReleaseCloudDeployment("rel-1"), null);
    assert.equal(await removeSiteCloudFunction("site-1", h.deps), false);
  });
});

test("reconcile убирает зависшие создания старше 10 минут и не трогает свежие и готовые", async () => {
  await withWorkspace(async functionsDir => {
    const h = harness();
    await deploySiteRelease({ site: { siteId: "site-1", slug: "demo" }, releaseId: "rel-1", manifest, functionsDir }, h.deps);
    const ready = (await getReleaseCloudDeployment("rel-1"))!;
    await setReleaseCloudDeployment({
      ...ready, releaseId: "rel-old", versionId: "ver-old", versionTag: "r-rel-old",
      packageObject: "webnestdev/functions-packages/site-1/rel-old.zip",
      status: "creating", updatedAt: "2026-12-24T00:00:00.000Z",
    });
    await setReleaseCloudDeployment({
      ...ready, releaseId: "rel-fresh", versionId: "ver-fresh", versionTag: "r-rel-fresh",
      packageObject: "webnestdev/functions-packages/site-1/rel-fresh.zip",
      status: "creating", updatedAt: new Date().toISOString(),
    });
    h.calls.length = 0;
    const result = await reconcileCloudDeployments(h.deps);
    assert.equal(result.checked, 2);
    assert.equal(result.cleaned, 1);
    assert.equal(result.errors, 0);
    assert.deepEqual(h.calls, [
      "removeTag:ver-old:r-rel-old",
      "deleteVersion:ver-old",
      "remove:webnestdev/functions-packages/site-1/rel-old.zip",
    ]);
    assert.equal(await getReleaseCloudDeployment("rel-old"), null);
    assert.equal((await getReleaseCloudDeployment("rel-fresh"))?.status, "creating");
    assert.equal((await getReleaseCloudDeployment("rel-1"))?.status, "ready");
    assert.ok(h.stored.has("webnestdev/functions-packages/site-1/rel-1.zip"));
  });
});
