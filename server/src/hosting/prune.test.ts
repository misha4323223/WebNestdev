import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_STORAGE = "json";
process.env.HOSTING_S3_ENABLED = "0";
const root = await mkdtemp(path.join(tmpdir(), "hosting-prune-"));
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
process.env.WEBNESTDEV_SITES_DIR = path.join(root, "sites");
const sitesDir = path.join(root, "sites");

const { createSite, beginPublish, finishPublish, listReleases } = await import("./site-store.js");
const { hostingManifestPath, hostingReleaseDir } = await import("./paths.js");
const { pruneOldReleases } = await import("./publisher.js");

async function exists(file: string) {
  return access(file).then(() => true, () => false);
}

test("pruneOldReleases оставляет только два последних релиза", async t => {
  t.after(() => rm(root, { recursive: true, force: true }));
  const site = await createSite({ projectId: "project-prune", userId: "user-prune", nodeId: "node-a" });
  const ids: string[] = [];
  for (let index = 0; index < 4; index++) {
    const started = await beginPublish({ siteId: site.id, userId: site.userId, kind: "static-build", nodeId: "node-a" });
    const dir = hostingReleaseDir(site.slug, started.release.id, sitesDir);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "index.html"), "<html>" + index + "</html>");
    await mkdir(path.dirname(hostingManifestPath(site.slug, started.release.id, sitesDir)), { recursive: true });
    await writeFile(hostingManifestPath(site.slug, started.release.id, sitesDir), "{}");
    await finishPublish({
      siteId: site.id,
      releaseId: started.release.id,
      userId: site.userId,
      kind: "static-build",
      bytes: 100 + index,
      storedBytes: 100 + index,
      files: 1,
      sha256: "sha-" + index,
      manifestJson: "{}",
      routeManifestJson: "",
      routingMode: "static",
      storageKey: "",
      manifestKey: "",
    });
    ids.push(started.release.id);
    await new Promise(resolve => setTimeout(resolve, 5));
  }

  await pruneOldReleases(site, ids[3], 2, sitesDir);

  const kept = await listReleases(site.id, 100);
  assert.deepEqual(kept.map(release => release.id), [ids[3], ids[2]]);
  assert.equal(await exists(hostingReleaseDir(site.slug, ids[0], sitesDir)), false);
  assert.equal(await exists(hostingReleaseDir(site.slug, ids[1], sitesDir)), false);
  assert.equal(await exists(hostingReleaseDir(site.slug, ids[2], sitesDir)), true);
  assert.equal(await exists(hostingReleaseDir(site.slug, ids[3], sitesDir)), true);
});
