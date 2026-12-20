import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// Задачи в тесте живут в JSON-файле: общая таблица не нужна, проверяется очередь и захват.
const root = await mkdtemp(path.join(tmpdir(), "nestdev-canvas-store-"));
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = root;
delete process.env.DATABASE_URL;

const { claimCanvasTask, createCanvasTask, listCanvasTasks, pruneCanvasTasks, removeProjectCanvasTasks } =
  await import("./store.js");
const { normalizeCanvasSelection, canvasSelectionSchema } = await import("./selection.js");

function makeSelection() {
  return normalizeCanvasSelection(canvasSelectionSchema.parse({
    kind: "element",
    label: "button.cta «Купить»",
    selector: "section.hero > button.cta",
    text: "Купить",
    html: "<button class=\"cta\">Купить</button>",
    styles: "цвет rgb(0, 0, 0)",
    rect: { x: 10, y: 20, width: 100, height: 40 },
    page: { path: "/", search: "", scrollX: 0, scrollY: 0, width: 1280, height: 800 },
    elements: [],
  }));
}

test("задача создаётся ожидающей, забирается один раз и не достаётся второму чату", async () => {
  const projectId = "p-queue";
  const created = await createCanvasTask({
    projectId,
    createdBy: { id: "u1", email: "u1@test" },
    comment: "Сделай крупнее",
    selection: makeSelection(),
    screenshot: null,
    prompt: "Задача из канваса предпросмотра…",
    now: "2026-12-20T10:00:00.000Z",
  });
  assert.equal(created.status, "pending");
  assert.equal(created.screenshot, null);

  const pending = await listCanvasTasks(projectId);
  assert.equal(pending.length, 1);
  assert.equal(pending[0]!.id, created.id);

  const claimed = await claimCanvasTask(projectId, created.id, "chat-1");
  assert.equal(claimed?.status, "claimed");
  assert.equal(claimed?.claimedBy, "chat-1");
  assert.equal(await claimCanvasTask(projectId, created.id, "chat-2"), null, "второй чат задачу не заберёт");
  assert.equal((await listCanvasTasks(projectId)).length, 0, "в ожидающих её больше нет");
  assert.equal((await listCanvasTasks(projectId, { status: "claimed" })).length, 1);
});

test("очередь отдаётся по порядку, старые задачи чистятся, удаление проекта убирает его задачи", async () => {
  const projectId = "p-order";
  for (const [index, at] of ["2026-12-20T08:00:00.000Z", "2026-12-20T09:00:00.000Z"].entries()) {
    await createCanvasTask({
      projectId,
      createdBy: { id: "u1", email: "u1@test" },
      comment: "Шаг " + (index + 1),
      selection: makeSelection(),
      screenshot: null,
      prompt: "Задача " + (index + 1),
      now: at,
    });
  }
  const tasks = await listCanvasTasks(projectId);
  assert.deepEqual(tasks.map(task => task.comment), ["Шаг 1", "Шаг 2"]);

  await pruneCanvasTasks(projectId, 24 * 60 * 60 * 1000, Date.parse("2026-12-21T08:30:00.000Z"));
  const left = await listCanvasTasks(projectId);
  assert.deepEqual(left.map(task => task.comment), ["Шаг 2"], "задача старше суток удалена");

  await removeProjectCanvasTasks(projectId);
  assert.equal((await listCanvasTasks(projectId)).length, 0);
});
