import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/** A plain HTTP GET to `/ws` is not a WebSocket handshake and must answer 426. */
const root = await mkdtemp(path.join(tmpdir(), "wnd-ws-upgrade-"));
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
delete process.env.DATABASE_URL;

const Fastify = (await import("fastify")).default;
const websocket = (await import("@fastify/websocket")).default;
const { registerAgentWebSocket } = await import("./agent-ws.js");

test("обычный GET /ws отвечает 426 Upgrade Required, а не 500", async t => {
  const app = Fastify();
  await app.register(websocket);
  await registerAgentWebSocket(app, { run: async () => {} } as never);
  await app.ready();
  t.after(async () => { await app.close(); });

  const response = await app.inject({ method: "GET", url: "/ws" });
  assert.equal(response.statusCode, 426);
  assert.equal(response.headers.upgrade, "websocket");
  assert.equal(response.json().code, "UPGRADE_REQUIRED");

  const withQuery = await app.inject({ method: "GET", url: "/ws?projectId=p1" });
  assert.equal(withQuery.statusCode, 426, "тот же ответ и с query-параметром");
});
