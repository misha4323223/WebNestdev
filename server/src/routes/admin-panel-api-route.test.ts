import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_NODE_ID = "node-2";
process.env.WEBNESTDEV_API_ADDRESS = "10.0.0.5:8791";
process.env.WEBNESTDEV_REMOTE_NODES = JSON.stringify([
  { id: "node-1", address: "10.0.0.4:8790" },
  { id: "node-3", address: "10.0.0.6:8790" },
]);
process.env.PANEL_API_VIA_NODE1 = "1";
const root = await mkdtemp(path.join(tmpdir(), "admin-panel-api-route-"));
process.env.WEBNESTDEV_DATA_DIR = root;
process.env.WEBNESTDEV_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
process.env.CUSTOM_DOMAINS_CADDY_DIR = path.join(root, "caddy-custom");

const Fastify = (await import("fastify")).default;
const { registerAdminPanelApiRouteRoutes } = await import("./admin-panel-api-route.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");
const { syncPanelApiMapOnStartup } = await import("../panel-api/caddy-map.js");
const { upsertNode } = await import("../nodes/node-store.js");
const { ZodError } = await import("zod");

const admin = await createAdmin("route-admin@example.test", "correct-horse-battery");
const session = await createAdminSession(admin.id);
const auth = { authorization: "Bearer " + session.token };
const app = Fastify();
app.setErrorHandler((error, _request, reply) => {
  if (error instanceof ZodError) return reply.code(400).send({ error: "Некорректный запрос" });
  return reply.code(500).send({ error: "Внутренняя ошибка сервера" });
});
await registerAdminPanelApiRouteRoutes(app);

const mapFile = path.join(root, "caddy-custom", "panel-api.map");

type View = {
  localNodeId: string;
  target: string | null;
  saved: boolean;
  source: string;
  upstream: string | null;
  reloadSeconds: number;
  nodes: Array<{ id: string; upstream: string; local: boolean; status: string | null }>;
};

test("маршрут API панели: легаси-переменная, выбор ноды, выключение и отказы", async () => {
  try {
    // Пока выбора нет, нода с PANEL_API_VIA_NODE1=1 пишет map как раньше — на API node-1.
    await syncPanelApiMapOnStartup();
    const legacyMap = await readFile(mapFile, "utf8");
    assert.match(legacyMap, /^\tnode-2 "10\.0\.0\.4:8787"$/m);
    assert.match(legacyMap, /^\tnode-1 "local"$/m);
    assert.match(legacyMap, /^\tnode-3 "10\.0\.0\.4:8787"$/m);

    const anonymous = await app.inject({ method: "GET", url: "/api/admin/nodes/panel-api-route" });
    assert.equal(anonymous.statusCode, 401);

    const initial = await app.inject({ method: "GET", url: "/api/admin/nodes/panel-api-route", headers: auth });
    assert.equal(initial.statusCode, 200);
    const initialBody = initial.json() as View;
    assert.equal(initialBody.localNodeId, "node-2");
    assert.equal(initialBody.target, "node-1");
    assert.equal(initialBody.saved, false);
    assert.equal(initialBody.source, "env");
    assert.equal(initialBody.upstream, "10.0.0.4:8787");
    assert.deepEqual(initialBody.nodes.map(node => node.id), ["node-1", "node-2", "node-3"]);
    assert.equal(initialBody.nodes.find(node => node.id === "node-2")?.local, true);

    const badConfirm = await app.inject({
      method: "PUT", url: "/api/admin/nodes/panel-api-route", headers: auth,
      payload: { target: "node-1", confirm: false },
    });
    assert.equal(badConfirm.statusCode, 400);

    const badShape = await app.inject({
      method: "PUT", url: "/api/admin/nodes/panel-api-route", headers: auth,
      payload: { target: "node-1", confirm: true, extra: 1 },
    });
    assert.equal(badShape.statusCode, 400);

    const unknown = await app.inject({
      method: "PUT", url: "/api/admin/nodes/panel-api-route", headers: auth,
      payload: { target: "node-9", confirm: true },
    });
    assert.equal(unknown.statusCode, 400);
    assert.equal((unknown.json() as { code: string }).code, "UNKNOWN_TARGET");
    // Отказ не должен менять map-файл.
    assert.match(await readFile(mapFile, "utf8"), /^\tnode-2 "10\.0\.0\.4:8787"$/m);

    // В реестре у выключенной node-3 остался online, но heartbeat старый: экран и предупреждение
    // должны видеть offline.
    const now = new Date().toISOString();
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
    const staleView = await app.inject({ method: "GET", url: "/api/admin/nodes/panel-api-route", headers: auth });
    assert.equal(staleView.statusCode, 200);
    assert.equal((staleView.json() as View).nodes.find(node => node.id === "node-3")?.status, "offline");
    const pickStale = await app.inject({
      method: "PUT", url: "/api/admin/nodes/panel-api-route", headers: auth,
      payload: { target: "node-3", confirm: true },
    });
    assert.equal(pickStale.statusCode, 200);
    assert.match((pickStale.json() as { warning?: string }).warning ?? "", /offline/);

    const pickNode1 = await app.inject({
      method: "PUT", url: "/api/admin/nodes/panel-api-route", headers: auth,
      payload: { target: "node-1", confirm: true },
    });
    assert.equal(pickNode1.statusCode, 200);
    const picked = pickNode1.json() as View & { saved: boolean };
    assert.equal(picked.saved, true);
    assert.equal(picked.target, "node-1");
    assert.equal(picked.source, "admin");
    assert.equal(picked.upstream, "10.0.0.4:8787");
    assert.equal(picked.nodes.find(node => node.id === "node-3")?.status, "offline");
    const node1Map = await readFile(mapFile, "utf8");
    assert.match(node1Map, /^\tnode-1 "local"$/m);
    assert.match(node1Map, /^\tnode-2 "10\.0\.0\.4:8787"$/m);
    assert.match(node1Map, /^\tdefault "local"$/m);
    // Сохранённый выбор важнее PANEL_API_VIA_NODE1=1 в окружении.
    const afterPick = await app.inject({ method: "GET", url: "/api/admin/nodes/panel-api-route", headers: auth });
    assert.equal((afterPick.json() as View).source, "admin");
    assert.equal((afterPick.json() as View).target, "node-1");

    // Выбор API node-2: сама node-2 отвечает локально, node-1 и node-3 ходят на 10.0.0.5:8787.
    const pickNode2 = await app.inject({
      method: "PUT", url: "/api/admin/nodes/panel-api-route", headers: auth,
      payload: { target: "node-2", confirm: true },
    });
    assert.equal(pickNode2.statusCode, 200);
    const pickedNode2 = pickNode2.json() as View;
    assert.equal(pickedNode2.upstream, null, "локальная нода не ходит в свой же опубликованный порт");
    const node2Map = await readFile(mapFile, "utf8");
    assert.match(node2Map, /^\tnode-2 "local"$/m);
    assert.match(node2Map, /^\tnode-1 "10\.0\.0\.5:8787"$/m);

    // Выключение: target: null — каждая нода отвечает своим API, легаси-переменная не работает.
    const off = await app.inject({
      method: "PUT", url: "/api/admin/nodes/panel-api-route", headers: auth,
      payload: { target: null, confirm: true },
    });
    assert.equal(off.statusCode, 200);
    const offBody = off.json() as View;
    assert.equal(offBody.target, null);
    assert.equal(offBody.saved, true);
    assert.equal(offBody.source, "admin");
    assert.equal(offBody.upstream, null);
    const offMap = await readFile(mapFile, "utf8");
    assert.doesNotMatch(offMap, /10\.0\.0\.\d/);
    assert.match(offMap, /^\tdefault "local"$/m);

    // Выбор, сохранённый другой репликой (её процесс перезаписал общий env.json), должен
    // быть виден GET сразу: перед чтением процесса сверяет кэш платформы с общим файлом.
    const { encryptSecret } = await import("../storage/secret-crypto.js");
    const envFile = path.join(root, "platform", "env.json");
    await writeFile(envFile, JSON.stringify({
      version: 1,
      values: {
        PANEL_API_ROUTE: {
          value: encryptSecret(JSON.stringify({ version: 1, target: "node-1" })),
          preview: "",
          updatedAt: "2026-12-25T19:00:00.000Z",
        },
      },
    }));
    const future = new Date(Date.now() + 2000);
    await utimes(envFile, future, future);
    const fromOtherReplica = await app.inject({ method: "GET", url: "/api/admin/nodes/panel-api-route", headers: auth });
    assert.equal(fromOtherReplica.statusCode, 200);
    const replicaBody = fromOtherReplica.json() as View;
    assert.equal(replicaBody.target, "node-1");
    assert.equal(replicaBody.saved, true);
    assert.equal(replicaBody.source, "admin");
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
    delete process.env.WEBNESTDEV_STORAGE;
    delete process.env.WEBNESTDEV_DATA_DIR;
    delete process.env.WEBNESTDEV_NODE_ID;
    delete process.env.WEBNESTDEV_API_ADDRESS;
    delete process.env.WEBNESTDEV_REMOTE_NODES;
    delete process.env.PANEL_API_VIA_NODE1;
    delete process.env.WEBNESTDEV_ENCRYPTION_KEY;
    delete process.env.CUSTOM_DOMAINS_CADDY_DIR;
  }
});
