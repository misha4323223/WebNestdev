import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";

/**
 * Живой канал совместной работы: подписка через `/ws?projectId=...` проверяет доступ и
 * доставляет события проекта только его участникам. Первое сообщение обязано нести
 * короткоживущий тикет, выданный `/api/ws-ticket` по cookie сессии.
 */
const root = await mkdtemp(path.join(tmpdir(), "wnd-collab-ws-"));
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
process.env.WEBNESTDEV_SITES_DIR = path.join(root, "sites");
process.env.WEBNESTDEV_SANDBOX_DIR = path.join(root, "sandboxes");
delete process.env.DATABASE_URL;

const Fastify = (await import("fastify")).default;
const cookie = (await import("@fastify/cookie")).default;
const websocket = (await import("@fastify/websocket")).default;
const { createUser, createSession } = await import("../auth/auth-store.js");
const { createProject } = await import("../project-store.js");
const { registerAgentWebSocket } = await import("../routes/agent-ws.js");
const { publishProjectEvent, projectEventSubscriberCount } = await import("./events.js");

const app = Fastify();
await app.register(cookie);
await app.register(websocket);
await registerAgentWebSocket(app, { run: async () => {} } as never);
const address = await app.listen({ port: 0, host: "127.0.0.1" });
const port = new URL(address).port;

test.after(async () => {
  await app.close();
});

function cookieForSession(sessionId: string) {
  return "webnestdev_session=" + sessionId;
}

async function ticketFor(cookieHeader: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/ws-ticket",
    headers: { cookie: cookieHeader },
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.match(String(response.headers["cache-control"]), /no-store/);
  return response.json().ticket as string;
}

function openSocket(projectId: string, cookieHeader: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket("ws://127.0.0.1:" + port + "/ws?projectId=" + encodeURIComponent(projectId), {
      headers: { cookie: cookieHeader },
    });
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function nextClose(socket: WebSocket) {
  return new Promise<{ code: number; reason: string }>(resolve => {
    socket.once("close", (code, reason) => resolve({ code, reason: String(reason) }));
  });
}

function nextMessage(socket: WebSocket, predicate: (message: Record<string, unknown>) => boolean, timeoutMs = 3000) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("message", onMessage);
      reject(new Error("Сообщение от сокета не пришло за " + timeoutMs + " мс"));
    }, timeoutMs);
    const onMessage = (raw: WebSocket.RawData) => {
      let parsed: unknown;
      try { parsed = JSON.parse(raw.toString()); } catch { return; }
      if (!parsed || typeof parsed !== "object" || !predicate(parsed as Record<string, unknown>)) return;
      clearTimeout(timer);
      socket.off("message", onMessage);
      resolve(parsed as Record<string, unknown>);
    };
    socket.on("message", onMessage);
  });
}

test("участник подписывается на события проекта и получает изменения чата", async () => {
  const owner = await createUser("ws-owner@example.test", "user-password-123");
  const project = await createProject("Общий проект", undefined, owner.id);
  const session = await createSession(owner.id);
  const cookieHeader = cookieForSession(session.id);
  const ticket = await ticketFor(cookieHeader);
  const socket = await openSocket(project.id, cookieHeader);
  try {
    socket.send(JSON.stringify({ type: "collab.ping", ticket }));
    assert.equal((await nextMessage(socket, message => message.type === "collab.pong")).type, "collab.pong");

    // Тикет нужен только в первом сообщении; дальше сокет уже проверен.
    socket.send(JSON.stringify({ type: "collab.subscribe", projectId: project.id }));
    const subscribed = await nextMessage(socket, message => message.type === "collab.subscribed");
    assert.equal(subscribed.projectId, project.id);
    assert.equal(projectEventSubscriberCount(project.id), 1);

    const eventPromise = nextMessage(socket, message => message.type === "conversation.changed");
    publishProjectEvent(project.id, { type: "conversation.changed", conversationId: "c1", reason: "user" });
    const event = await eventPromise;
    assert.equal(event.conversationId, "c1");
    assert.equal(event.reason, "user");
  } finally {
    socket.close();
  }
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(projectEventSubscriberCount(project.id), 0);
});

test("чужой аккаунт не может подписаться на события проекта", async () => {
  const owner = await createUser("ws-owner2@example.test", "user-password-123");
  const stranger = await createUser("ws-stranger@example.test", "user-password-123");
  const project = await createProject("Закрытый проект", undefined, owner.id);
  const session = await createSession(stranger.id);
  const cookieHeader = cookieForSession(session.id);
  const ticket = await ticketFor(cookieHeader);
  const socket = await openSocket(project.id, cookieHeader);
  try {
    const errorPromise = nextMessage(socket, message => message.type === "collab.error");
    socket.send(JSON.stringify({ type: "collab.subscribe", projectId: project.id, ticket }));
    const error = await errorPromise;
    assert.equal(error.code, "NOT_FOUND");
    assert.equal(projectEventSubscriberCount(project.id), 0);
  } finally {
    socket.close();
  }
});

test("без тикета или с чужим тикетом сокет закрывается до подписки", async () => {
  const owner = await createUser("ws-owner3@example.test", "user-password-123");
  const stranger = await createUser("ws-stranger3@example.test", "user-password-123");
  const project = await createProject("Проект с тикетом", undefined, owner.id);
  const ownerCookie = cookieForSession((await createSession(owner.id)).id);
  const strangerCookie = cookieForSession((await createSession(stranger.id)).id);
  const strangerTicket = await ticketFor(strangerCookie);

  const unauthenticated = await app.inject({ method: "POST", url: "/api/ws-ticket" });
  assert.equal(unauthenticated.statusCode, 401, "тикет не выдаётся без cookie сессии");

  for (const [label, ticket] of [["без тикета", undefined], ["с чужим тикетом", strangerTicket]] as const) {
    const socket = await openSocket(project.id, ownerCookie);
    try {
      const errorPromise = nextMessage(socket, message => message.type === "error");
      const closePromise = nextClose(socket);
      socket.send(JSON.stringify({ type: "collab.subscribe", projectId: project.id, ...(ticket ? { ticket } : {}) }));
      const error = await errorPromise;
      assert.equal(error.code, "WS_TICKET_REQUIRED", label);
      const closed = await closePromise;
      assert.equal(closed.code, 1008, label);
      assert.equal(projectEventSubscriberCount(project.id), 0, label);
    } finally {
      socket.close();
    }
  }
});
