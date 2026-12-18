import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

test("migrateProjectToNode sends the migration to the project's owner node", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workspace-migrate-routing-"));
  const data = path.join(root, "data");
  const workspaces = path.join(root, "workspaces");
  const token = "r".repeat(40);
  process.env.WEBNESTDEV_DATA_DIR = data;
  process.env.WEBNESTDEV_STORAGE = "json";
  process.env.WEBNESTDEV_NODE_ID = "node-1";
  process.env.WEBNESTDEV_WORKSPACE_MODE = "local";
  process.env.WEBNESTDEV_LOCAL_WORKSPACE_DIR = workspaces;
  process.env.WEBNESTDEV_LOCAL_WORKSPACE_HOST_DIR = workspaces;
  process.env.WEBNESTDEV_INTERNAL_TOKEN = token;

  let seen: { path?: string; token?: string; body?: Record<string, unknown> } = {};
  const owner = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      seen = {
        path: request.url,
        token: String(request.headers["x-webnestdev-internal-token"] ?? ""),
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
      };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        projectId: "p1",
        from: "node-2",
        to: "node-3",
        snapshotKey: "test/k",
        bytes: 42,
        workspaceEpoch: 3,
      }));
    });
  });
  await new Promise<void>(resolve => owner.listen(0, "127.0.0.1", resolve));
  const address = owner.address();
  if (!address || typeof address === "string") throw new Error("owner has no port");

  try {
    const now = new Date().toISOString();
    await mkdir(path.join(data, "projects"), { recursive: true });
    await writeFile(
      path.join(data, "projects", "p1.json"),
      JSON.stringify({
        id: "p1",
        name: "P1",
        userId: "u1",
        node: "node-2",
        workspaceMode: "local",
        workspaceEpoch: 2,
        createdAt: now,
        updatedAt: now,
      }),
    );
    const { upsertNode } = await import("../nodes/node-store.js");
    await upsertNode({
      id: "node-2",
      address: "127.0.0.1:8790",
      apiAddress: "127.0.0.1:" + address.port,
      workspaceMode: "local",
      status: "online",
      memoryTotalMb: 4096,
      memoryUsedMb: 0,
      containers: 0,
      diskTotalMb: 19_000,
      diskFreeMb: 12_000,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });

    const { migrateProjectToNode } = await import("./workspace-migration.js");
    const result = await migrateProjectToNode("p1", "u1", "node-3");
    assert.equal(seen.path, "/api/internal/workspace/migrate");
    assert.equal(seen.token, token);
    assert.deepEqual(seen.body, { projectId: "p1", userId: "u1", targetNode: "node-3" });
    assert.equal(result.from, "node-2");
    assert.equal(result.to, "node-3");
    assert.equal(result.workspaceEpoch, 3);

    // Запрос шёл не на владельца: локальная нода pin не меняла.
    const { getProject } = await import("../project-store.js");
    assert.equal((await getProject("p1"))?.node, "node-2");
  } finally {
    await new Promise<void>(resolve => owner.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
    delete process.env.WEBNESTDEV_DATA_DIR;
    delete process.env.WEBNESTDEV_STORAGE;
    delete process.env.WEBNESTDEV_NODE_ID;
    delete process.env.WEBNESTDEV_WORKSPACE_MODE;
    delete process.env.WEBNESTDEV_LOCAL_WORKSPACE_DIR;
    delete process.env.WEBNESTDEV_LOCAL_WORKSPACE_HOST_DIR;
    delete process.env.WEBNESTDEV_INTERNAL_TOKEN;
  }
});
