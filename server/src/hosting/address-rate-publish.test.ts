import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const root = await mkdtemp(path.join(tmpdir(), "webnestdev-address-publish-"));
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
process.env.WEBNESTDEV_SITES_DIR = path.join(root, "sites");
process.env.WEBNESTDEV_SANDBOX_DIR = path.join(root, "sandboxes");
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_NODE_ID = "rate-test-node";
process.env.HOSTING_ENABLED = "1";
delete process.env.DATABASE_URL;

const { createUser } = await import("../auth/auth-store.js");
const { createProject } = await import("../project-store.js");
const { createSite } = await import("./site-store.js");
const { reserveNewAddress } = await import("./address-rate-guard.js");
const { startPublish } = await import("./publisher.js");

test.after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("старт первой публикации упирается в лимит нового адреса до осмотра проекта", async () => {
  const user = await createUser("rate-limit@example.test", "rate-limit-password-123");
  const project = await createProject("Сайт с лимитом", undefined, user.id);
  const site = await createSite({
    projectId: project.id,
    userId: user.id,
    nodeId: process.env.WEBNESTDEV_NODE_ID as string,
    slug: "rate-limit-site",
  });

  // Свежий новый адрес этого же аккаунта: следующая первая публикация запрещена.
  await reserveNewAddress({ userId: user.id, siteId: "previous-site", slug: "previous", kind: "first-publish" });

  await assert.rejects(
    () => startPublish(site.id, user.id),
    (error: unknown) => {
      const candidate = error as { code?: string; statusCode?: number; message?: string };
      return candidate.code === "NEW_ADDRESS_RATE_LIMIT"
        && candidate.statusCode === 429
        && /через 30 мин/.test(candidate.message ?? "");
    },
  );
});
