import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root = await mkdtemp(path.join(tmpdir(), "nestdev-canvas-routes-"));
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = root;
delete process.env.DATABASE_URL;

const Fastify = (await import("fastify")).default;
const { registerCanvasRoutes } = await import("./canvas.js");
const { subscribeProjectEvents } = await import("../collaboration/events.js");

function body(overrides: Record<string, unknown> = {}) {
  return {
    comment: "Сделай кнопку крупнее",
    selection: {
      kind: "element",
      label: "button.cta «Купить»",
      selector: "section.hero > button.cta",
      text: "Купить",
      html: "<button class=\"cta\">Купить</button>",
      styles: "цвет rgb(255, 255, 255)",
      rect: { x: 40, y: 120, width: 180, height: 44 },
      page: { path: "/", search: "", scrollX: 0, scrollY: 0, width: 1280, height: 800 },
      elements: [],
    },
    ...overrides,
  };
}

async function appFor(options: { allow?: boolean; captureFails?: boolean } = {}) {
  let allow = options.allow ?? true;
  let captureFails = options.captureFails ?? false;
  const deps = {
    authorize: async (_request: unknown, reply: unknown, _projectId: string) => {
      if (!allow) {
        void (reply as { code: (status: number) => { send: (payload: unknown) => void } }).code(403).send({
          error: "У вас роль «Наблюдатель»: проект доступен только для чтения.",
          code: "VIEWER_READ_ONLY",
        });
        return null;
      }
      return { id: "owner-1", email: "owner@test", actorId: "actor-1", actorEmail: "actor@test" };
    },
    getSandbox: async () => ({ root }),
    capture: async ({ selection }: { selection: { rect: { width: number } } }) => {
      if (captureFails) throw new Error("браузер занят");
      assert.equal(selection.rect.width, 180);
      return { path: ".webnestdev/screenshots/canvas-test.png", url: "/api/projects/p1/screenshot?path=canvas-test" };
    },
  };
  const app = Fastify();
  // Тот же ответ на кривое тело, что даёт общий обработчик ошибок в index.ts.
  app.setErrorHandler((error, _request, reply) => {
    const status = (error as { name?: string }).name === "ZodError" ? 400 : 500;
    return reply.code(status).send({ error: (error as Error).message });
  });
  await registerCanvasRoutes(app, deps as never);
  await app.ready();
  return { app, setAllow: (value: boolean) => { allow = value; }, setCaptureFails: (value: boolean) => { captureFails = value; } };
}

test("создание задачи публикует событие и ставит в очередь, чат забирает её один раз", async () => {
  const { app } = await appFor();
  const events: Array<Record<string, unknown>> = [];
  const unsubscribe = subscribeProjectEvents("p-routes", event => events.push(event));
  try {
    const created = await app.inject({ method: "POST", url: "/api/projects/p-routes/canvas-tasks", payload: body() });
    assert.equal(created.statusCode, 201, created.body);
    const task = created.json().task;
    assert.equal(task.status, "pending");
    assert.equal(task.createdBy.email, "actor@test");
    assert.equal(task.selection.rect.width, 180);
    assert.equal(task.screenshot.path, ".webnestdev/screenshots/canvas-test.png");
    assert.match(task.prompt, /Селектор: section\.hero > button\.cta/);
    assert.match(task.prompt, /Скриншот участка: \.webnestdev\/screenshots\/canvas-test\.png/);
    assert.match(task.prompt, /Что сделать: Сделай кнопку крупнее$/);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.type, "canvas.task");
    assert.equal(events[0]!.taskId, task.id);

    const listed = await app.inject({ method: "GET", url: "/api/projects/p-routes/canvas-tasks" });
    assert.equal(listed.statusCode, 200);
    assert.equal(listed.json().tasks.length, 1);

    const claimed = await app.inject({ method: "POST", url: "/api/projects/p-routes/canvas-tasks/" + task.id + "/claim" });
    assert.equal(claimed.statusCode, 200);
    assert.equal(claimed.json().task.status, "claimed");
    assert.equal(claimed.json().task.claimedBy, "actor-1");

    const again = await app.inject({ method: "POST", url: "/api/projects/p-routes/canvas-tasks/" + task.id + "/claim" });
    assert.equal(again.statusCode, 409);
    assert.equal(again.json().code, "CANVAS_TASK_UNAVAILABLE");
  } finally {
    unsubscribe();
    await app.close();
  }
});

test("сбой снимка не отменяет задачу: агент получает выделение без скриншота", async () => {
  const { app } = await appFor({ captureFails: true });
  const response = await app.inject({ method: "POST", url: "/api/projects/p-noshot/canvas-tasks", payload: body({ comment: "" }) });
  assert.equal(response.statusCode, 201, response.body);
  const task = response.json().task;
  assert.equal(task.screenshot, null);
  assert.equal(task.prompt.includes("Скриншот участка"), false);
  assert.match(task.prompt, /Что сделать: Исправь выделенное место\.$/);
  await app.close();
});

test("наблюдатель не может создать задачу, а кривое тело отклоняется", async () => {
  const { app, setAllow } = await appFor({ allow: false });
  const denied = await app.inject({ method: "POST", url: "/api/projects/p-viewer/canvas-tasks", payload: body() });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().code, "VIEWER_READ_ONLY");
  setAllow(true);
  const invalid = await app.inject({ method: "POST", url: "/api/projects/p-viewer/canvas-tasks", payload: { selection: { kind: "element" } } });
  assert.equal(invalid.statusCode, 400);
  await app.close();
});
