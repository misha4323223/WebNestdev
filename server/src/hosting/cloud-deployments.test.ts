import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  clearReleaseCloudDeployment,
  clearSiteCloudFunction,
  clearSiteReleaseDeployments,
  getReleaseCloudDeployment,
  getSiteCloudFunction,
  listUnsettledReleaseDeployments,
  setReleaseCloudDeployment,
  setSiteCloudFunction,
  type ReleaseCloudDeployment,
} from "./cloud-deployments.js";

async function withDataDir(action: () => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), "wnd-cloud-deployments-"));
  const previous = process.env.WEBNESTDEV_DATA_DIR;
  process.env.WEBNESTDEV_DATA_DIR = dir;
  try {
    await action();
  } finally {
    if (previous === undefined) delete process.env.WEBNESTDEV_DATA_DIR;
    else process.env.WEBNESTDEV_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

function deployment(overrides: Partial<ReleaseCloudDeployment>): ReleaseCloudDeployment {
  return {
    releaseId: "rel-1",
    siteId: "site-1",
    functionId: "fn-1",
    versionId: "ver-1",
    versionTag: "r-rel-1",
    runtime: "nodejs22",
    memoryMb: 256,
    timeoutMs: 15_000,
    packageBucket: "bucket",
    packageObject: "prefix/site-1/rel-1.zip",
    packageSha256: "abc",
    status: "ready",
    error: "",
    updatedAt: "2026-12-24T00:00:00.000Z",
    ...overrides,
  };
}

test("привязка функции сайта сохраняется, перезаписывается и очищается", async () => {
  await withDataDir(async () => {
    assert.equal(await getSiteCloudFunction("site-1"), null);
    await setSiteCloudFunction({ siteId: "site-1", functionId: "fn-1", functionName: "wnd-site-site-1" });
    assert.equal((await getSiteCloudFunction("site-1"))?.functionId, "fn-1");
    await setSiteCloudFunction({ siteId: "site-1", functionId: "fn-2", functionName: "wnd-site-site-1" });
    assert.equal((await getSiteCloudFunction("site-1"))?.functionId, "fn-2");
    await clearSiteCloudFunction("site-1");
    assert.equal(await getSiteCloudFunction("site-1"), null);
  });
});

test("привязка релиза сохраняется и читается по releaseId", async () => {
  await withDataDir(async () => {
    assert.equal(await getReleaseCloudDeployment("rel-1"), null);
    await setReleaseCloudDeployment(deployment({}));
    const loaded = await getReleaseCloudDeployment("rel-1");
    assert.equal(loaded?.versionId, "ver-1");
    assert.equal(loaded?.versionTag, "r-rel-1");
    assert.equal(loaded?.memoryMb, 256);
    assert.equal(loaded?.status, "ready");
    await setReleaseCloudDeployment({ ...deployment({ releaseId: "rel-1", status: "failed", error: "boom" }) });
    assert.equal((await getReleaseCloudDeployment("rel-1"))?.status, "failed");
    await clearReleaseCloudDeployment("rel-1");
    assert.equal(await getReleaseCloudDeployment("rel-1"), null);
  });
});

test("reconcile видит только незавершённые развёртывания (creating/deleting)", async () => {
  await withDataDir(async () => {
    await setReleaseCloudDeployment(deployment({ releaseId: "rel-ready", status: "ready" }));
    await setReleaseCloudDeployment(deployment({ releaseId: "rel-creating", status: "creating", updatedAt: "2026-12-24T00:00:02.000Z" }));
    await setReleaseCloudDeployment(deployment({ releaseId: "rel-deleting", status: "deleting", updatedAt: "2026-12-24T00:00:01.000Z" }));
    await setReleaseCloudDeployment(deployment({ releaseId: "rel-failed", status: "failed" }));
    const pending = await listUnsettledReleaseDeployments();
    assert.deepEqual(pending.map(item => item.releaseId), ["rel-deleting", "rel-creating"]);
  });
});

test("очистка привязок удалённого сайта не трогает чужие релизы", async () => {
  await withDataDir(async () => {
    await setReleaseCloudDeployment(deployment({ releaseId: "rel-1", siteId: "site-1" }));
    await setReleaseCloudDeployment(deployment({ releaseId: "rel-2", siteId: "site-2" }));
    await clearSiteReleaseDeployments("site-1");
    assert.equal(await getReleaseCloudDeployment("rel-1"), null);
    assert.equal((await getReleaseCloudDeployment("rel-2"))?.siteId, "site-2");
  });
});
