import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";

/**
 * CSWSH: браузер прикладывает cookie сессии к WebSocket-рукопожатию с любого сайта.
 * Чужой Origin должен получать 403 до upgrade, а разрешённые адреса панели — 101.
 */
const root = await mkdtemp(path.join(tmpdir(), "wnd-ws-origin-"));
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
delete process.env.DATABASE_URL;
const previousOrigins = process.env.WEBNESTDEV_ALLOWED_ORIGINS;
process.env.WEBNESTDEV_ALLOWED_ORIGINS = "https://nestdev.ru";

const Fastify = (await import("fastify")).default;
const cookie = (await import("@fastify/cookie")).default;
const websocket = (await import("@fastify/websocket")).default;
const { registerAgentWebSocket } = await import("./agent-ws.js");

const app = Fastify();
await app.register(cookie);
await app.register(websocket);
await registerAgentWebSocket(app, { run: async () => {} } as never);
const address = await app.listen({ port: 0, host: "127.0.0.1" });
const port = new URL(address).port;
const url = "ws://127.0.0.1:" + port + "/ws";

test.after(async () => {
  await app.close();
  if (previousOrigins === undefined) delete process.env.WEBNESTDEV_ALLOWED_ORIGINS;
  else process.env.WEBNESTDEV_ALLOWED_ORIGINS = previousOrigins;
});

function handshake(origin?: string) {
  return new Promise<{ socket?: WebSocket; status?: number }>((resolve, reject) => {
    const socket = new WebSocket(url, origin ? { origin } : {});
    socket.once("open", () => resolve({ socket }));
    socket.once("unexpected-response", (_request, response) => {
      response.resume();
      resolve({ status: response.statusCode });
    });
    socket.once("error", error => {
      // После unexpected-response ошибка клиента уже не нужна; до него — это сбой теста.
      if (socket.readyState === WebSocket.CLOSED) reject(error);
    });
  });
}

test("чужой Origin и запрос без Origin получают 403 до upgrade", async () => {
  for (const origin of ["https://evil.com", "http://nestdev.ru", "https://nestdev.ru.evil.com", "null", undefined]) {
    const result = await handshake(origin);
    assert.equal(result.socket, undefined, "сокет не должен открыться: " + String(origin));
    assert.equal(result.status, 403, "ожидается 403 до upgrade: " + String(origin));
  }
});

test("https://nestdev.ru и https://www.nestdev.ru получают 101", async () => {
  for (const origin of ["https://nestdev.ru", "https://www.nestdev.ru"]) {
    const result = await handshake(origin);
    const socket = result.socket;
    assert.ok(socket, "рукопожатие с " + origin + " должно открыться");
    assert.equal(result.status, undefined);
    await new Promise<void>(resolve => {
      socket.once("close", () => resolve());
      socket.close();
    });
  }
});
