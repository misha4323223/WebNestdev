import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_NODE_ID = "local";
const root = await mkdtemp(path.join(tmpdir(), "admin-nodes-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const Fastify = (await import("fastify")).default;
const { registerAdminNodeRoutes } = await import("./admin-nodes.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");
const { upsertNode } = await import("../nodes/node-store.js");
const { recordPreviewStart, resetPreviewStartStatsForTests } = await import("../preview/preview-metrics.js");
const { ZodError } = await import("zod");

const admin = await createAdmin("nodes-admin@example.test", "correct-horse-battery");
const session = await createAdminSession(admin.id);
const auth = { authorization: "Bearer " + session.token };
const app = Fastify();
app.setErrorHandler((error, _request, reply) => {
  if (error instanceof ZodError) return reply.code(400).send({ error: "Некорректный запрос" });
  return reply.code(500).send({ error: "Внутренняя ошибка сервера" });
});
await registerAdminNodeRoutes(app);

test("nodes are visible to an admin and drain is an explicit status change", async () => {
  try {
    const now = new Date().toISOString();
    await upsertNode({
      id: "local",
      address: "",
      apiAddress: "",
      workspaceMode: "shared",
      status: "online",
      memoryTotalMb: 4096,
      memoryUsedMb: 1024,
      containers: 2,
      diskTotalMb: 19_000,
      diskFreeMb: 12_000,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });

    // Выключенная ВМ оставляет в реестре status: online, но heartbeat устарел: админка должна
    // видеть её offline, а не включённой.
    await upsertNode({
      id: "node-3",
      address: "10.0.0.6:8790",
      apiAddress: "10.0.0.6:8787",
      workspaceMode: "shared",
      status: "online",
      memoryTotalMb: 4096,
      memoryUsedMb: 0,
      containers: 0,
      diskTotalMb: 19_000,
      diskFreeMb: 10_000,
      lastSeenAt: "2026-12-18T10:35:50.000Z",
      createdAt: now,
      updatedAt: now,
    });

    // Свежий удалённый узел отдаёт последний cpuPercent из своего heartbeat.
    await upsertNode({
      id: "node-2",
      address: "10.0.0.5:8790",
      apiAddress: "10.0.0.5:8787",
      workspaceMode: "shared",
      status: "online",
      memoryTotalMb: 4096,
      memoryUsedMb: 1200,
      containers: 4,
      diskTotalMb: 19_000,
      diskFreeMb: 10_000,
      cpuPercent: 37.4,
      loadAvg1m: 1.52,
      cpuCores: 4,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });

    const anonymous = await app.inject({ method: "GET", url: "/api/admin/nodes" });
    assert.equal(anonymous.statusCode, 401);

    resetPreviewStartStatsForTests();
    for (let index = 1; index <= 20; index += 1) recordPreviewStart("local", index * 10, index !== 20);
    const listed = await app.inject({ method: "GET", url: "/api/admin/nodes", headers: auth });
    assert.equal(listed.statusCode, 200);
    const listBody = listed.json() as { localNodeId: string; nodes: Array<{ id: string; status: string; registryStatus: string; fresh: boolean; projects: number; previews: number; previewStarts: { count: number; p95Ms: number | null; failures: number }; freeMemoryMb: number; cpuPercent: number | null; loadAvg1m: number | null; cpuCores: number }> };
    assert.equal(listBody.localNodeId, "local");
    assert.equal(listBody.nodes[0]?.status, "online");
    const staleNode = listBody.nodes.find(node => node.id === "node-3");
    assert.equal(staleNode?.status, "offline", "stale online-узел приходит offline");
    assert.equal(staleNode?.registryStatus, "online", "сохранённый статус реестра виден отдельно");
    assert.equal(staleNode?.fresh, false);
    assert.equal(staleNode?.cpuPercent, null, "у offline-узла метрика CPU не рисует ложный ноль");
    assert.equal(staleNode?.loadAvg1m, null);
    const localNode = listBody.nodes[0];
    assert.ok(localNode?.cpuPercent === null || typeof localNode?.cpuPercent === "number");
    assert.equal(typeof localNode?.loadAvg1m, "number");
    assert.ok((localNode?.cpuCores ?? 0) > 0);
    const freshRemote = listBody.nodes.find(node => node.id === "node-2");
    assert.equal(freshRemote?.cpuPercent, 37.4);
    assert.equal(freshRemote?.loadAvg1m, 1.52);
    assert.equal(freshRemote?.cpuCores, 4);
    assert.equal(listBody.nodes[0]?.freeMemoryMb, 3072);
    assert.equal(listBody.nodes[0]?.previews, 0);
    assert.deepEqual(listBody.nodes[0]?.previewStarts, { count: 20, p95Ms: 190, failures: 1 });

    const registered = await app.inject({
      method: "POST",
      url: "/api/admin/nodes",
      headers: auth,
      payload: { id: "runner-a", address: "10.0.0.5:8790" },
    });
    assert.equal(registered.statusCode, 201);
    const registeredBody = registered.json() as { node: { id: string; address: string; status: string; freeMemoryMb: number } };
    assert.equal(registeredBody.node.id, "runner-a");
    assert.equal(registeredBody.node.status, "online");
    assert.equal(registeredBody.node.freeMemoryMb, 0);

    const switchover = await app.inject({
      method: "POST",
      url: "/api/admin/nodes/runner-a/switchover",
      headers: auth,
      payload: { confirm: true, reason: "освободить local" },
    });
    assert.equal(switchover.statusCode, 202);
    const switchoverBody = switchover.json() as { operation: { target: string; state: string } };
    assert.equal(switchoverBody.operation.target, "runner-a");
    assert.equal(switchoverBody.operation.state, "requested");

    const switchoverStatus = await app.inject({ method: "GET", url: "/api/admin/nodes/switchover", headers: auth });
    assert.equal(switchoverStatus.statusCode, 200);
    assert.equal((switchoverStatus.json() as { operation: { target: string } }).operation.target, "runner-a");

    const duplicateSwitchover = await app.inject({
      method: "POST",
      url: "/api/admin/nodes/runner-a/switchover",
      headers: auth,
      payload: { confirm: true },
    });
    assert.equal(duplicateSwitchover.statusCode, 409);
    assert.equal((duplicateSwitchover.json() as { code: string }).code, "SWITCHOVER_BUSY");

    const localRegistration = await app.inject({
      method: "POST",
      url: "/api/admin/nodes",
      headers: auth,
      payload: { id: "local", address: "10.0.0.6:8790" },
    });
    assert.equal(localRegistration.statusCode, 400);

    const badAddress = await app.inject({
      method: "POST",
      url: "/api/admin/nodes",
      headers: auth,
      payload: { id: "runner-b", address: "http://user:pass@10.0.0.5:8790" },
    });
    assert.equal(badAddress.statusCode, 400);

    const badConfirm = await app.inject({
      method: "POST",
      url: "/api/admin/nodes/local/status",
      headers: auth,
      payload: { status: "draining", confirm: false },
    });
    assert.equal(badConfirm.statusCode, 400);

    await app.inject({
      method: "POST",
      url: "/api/admin/nodes/runner-a/status",
      headers: auth,
      payload: { status: "offline", confirm: true },
    });
    await app.inject({
      method: "POST",
      url: "/api/admin/nodes/node-2/status",
      headers: auth,
      payload: { status: "offline", confirm: true },
    });

    const drained = await app.inject({
      method: "POST",
      url: "/api/admin/nodes/local/status",
      headers: auth,
      payload: { status: "draining", confirm: true },
    });
    assert.equal(drained.statusCode, 200);
    const drainBody = drained.json() as { node: { status: string }; warning?: string };
    assert.equal(drainBody.node.status, "draining");
    assert.match(drainBody.warning ?? "", /онлайн-узла/);

    const missing = await app.inject({
      method: "POST",
      url: "/api/admin/nodes/missing/status",
      headers: auth,
      payload: { status: "offline", confirm: true },
    });
    assert.equal(missing.statusCode, 404);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
    delete process.env.WEBNESTDEV_STORAGE;
    delete process.env.WEBNESTDEV_DATA_DIR;
    delete process.env.WEBNESTDEV_NODE_ID;
  }
});
