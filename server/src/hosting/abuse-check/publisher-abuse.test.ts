import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const root = await mkdtemp(path.join(tmpdir(), "webnestdev-abuse-publish-"));
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
process.env.WEBNESTDEV_SITES_DIR = path.join(root, "sites");
process.env.WEBNESTDEV_SANDBOX_DIR = path.join(root, "sandboxes");
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_NODE_ID = "abuse-publish-test";
process.env.HOSTING_ENABLED = "1";
process.env.HOSTING_ABUSE_AI = "0";
delete process.env.DATABASE_URL;
delete process.env.WEB_RISK_API_KEY;
delete process.env.URLHAUS_AUTH_KEY;
delete process.env.SUPPORT_EMAIL_TO;

const { createUser } = await import("../../auth/auth-store.js");
const { createProject } = await import("../../project-store.js");
const { createSite, getSite } = await import("../site-store.js");
const { startPublish } = await import("../publisher.js");
const { sandboxRootPath } = await import("../../sandbox/config.js");
const { getHostingAbuseCheck } = await import("./store.js");

test.after(async () => {
  await rm(root, { recursive: true, force: true });
});

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T | null | undefined;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("ожидание истекло");
}

test("успешная публикация ставит автопроверку в фон, и результат появляется сам", async () => {
  const user = await createUser("publish-check@example.test", "publish-check-password-123");
  const project = await createProject("Кофейня для проверки", undefined, user.id, { node: process.env.WEBNESTDEV_NODE_ID });
  const workspace = sandboxRootPath(project.id);
  await mkdir(workspace, { recursive: true });
  await writeFile(
    path.join(workspace, "index.html"),
    "<html><head><title>Кофейня «Утро»</title></head><body><h1>Кофе и выпечка</h1><p>Открыто с 8 до 22.</p></body></html>",
  );
  const site = await createSite({ projectId: project.id, userId: user.id, nodeId: process.env.WEBNESTDEV_NODE_ID as string, slug: "publish-check-site" });

  await startPublish(site.id, user.id);
  await waitFor(async () => {
    const current = await getSite(site.id);
    return current && current.status === "live" && current.publishingReleaseId === null ? current : null;
  });
  const check = await waitFor(() => getHostingAbuseCheck(site.id));
  assert.equal(check.status, "clean");
  assert.equal(check.action, "none");
  assert.equal(check.releaseId, (await getSite(site.id))?.activeReleaseId);
  assert.equal(check.sources.heuristics.state, "ok");
});
