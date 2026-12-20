import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireProjectUser } from "../auth/auth.js";
import { getSandbox } from "../sandbox-manager.js";
import { publishProjectEvent } from "../collaboration/events.js";
import { canvasSelectionSchema, normalizeCanvasSelection } from "../canvas/selection.js";
import { buildCanvasPrompt } from "../canvas/prompt.js";
import { captureCanvasArea } from "../canvas/capture.js";
import { claimCanvasTask, createCanvasTask, listCanvasTasks, pruneCanvasTasks } from "../canvas/store.js";
import type { CanvasScreenshot, CanvasSelection } from "../canvas/types.js";

/**
 * Маршруты живого канваса.
 *
 * Создать задачу и забрать её в чат может только редактор или владелец проекта: те же права,
 * что у запуска агента. Наблюдатель читает список (ему нечего отправлять). Создание задачи
 * публикует `canvas.task` в шину событий проекта, чтобы открытая рабочая область сразу
 * подхватила её в поле ввода агента; если рабочая область закрыта, задача ждёт на сервере.
 */
export type CanvasRouteDeps = {
  authorize: (request: unknown, reply: unknown, projectId: string) => Promise<{
    id: string;
    email?: string;
    actorId?: string;
    actorEmail?: string;
  } | null>;
  getSandbox: (projectId: string, ownerId: string) => Promise<{ root: string }>;
  capture: (input: {
    projectId: string;
    userId: string;
    root: string;
    selection: CanvasSelection;
  }) => Promise<CanvasScreenshot | null>;
};

const defaultDeps: CanvasRouteDeps = {
  authorize: (request, reply, projectId) => requireProjectUser(request as never, reply as never, projectId),
  getSandbox: (projectId, ownerId) => getSandbox(projectId, ownerId),
  capture: captureCanvasArea,
};

const paramsSchema = z.object({ id: z.string().min(1).max(200) });
const taskParamsSchema = z.object({ id: z.string().min(1).max(200), taskId: z.string().min(1).max(200) });

export async function registerCanvasRoutes(app: FastifyInstance, deps: CanvasRouteDeps = defaultDeps): Promise<void> {
  app.get("/api/projects/:id/canvas-tasks", async (request, reply) => {
    const p = paramsSchema.parse(request.params);
    const user = await deps.authorize(request, reply, p.id);
    if (!user) return;
    const q = z.object({
      status: z.enum(["pending", "claimed"]).optional(),
      limit: z.coerce.number().int().min(1).max(50).optional(),
    }).parse(request.query);
    return { tasks: await listCanvasTasks(p.id, { status: q.status ?? "pending", limit: q.limit ?? 20 }) };
  });

  app.post("/api/projects/:id/canvas-tasks", async (request, reply) => {
    const p = paramsSchema.parse(request.params);
    const user = await deps.authorize(request, reply, p.id);
    if (!user) return;
    const body = z.object({
      comment: z.string().max(2000).optional(),
      selection: canvasSelectionSchema,
    }).parse(request.body ?? {});
    const selection = normalizeCanvasSelection(body.selection);
    const comment = (body.comment ?? "").trim().slice(0, 2000);

    let screenshot: CanvasScreenshot | null = null;
    try {
      const sandbox = await deps.getSandbox(p.id, user.id);
      screenshot = await deps.capture({ projectId: p.id, userId: user.id, root: sandbox.root, selection })
        .catch(error => {
          console.warn("[canvas] снимок участка не сделан:", error instanceof Error ? error.message : error);
          return null;
        });
    } catch (error) {
      console.warn("[canvas] песочница недоступна, задача без снимка:", error instanceof Error ? error.message : error);
    }

    const prompt = buildCanvasPrompt({ comment, selection, screenshotPath: screenshot?.path ?? null });
    const task = await createCanvasTask({
      projectId: p.id,
      createdBy: { id: user.actorId ?? user.id, email: user.actorEmail ?? user.email ?? "" },
      comment,
      selection,
      screenshot,
      prompt,
    });
    publishProjectEvent(p.id, { type: "canvas.task", projectId: p.id, taskId: task.id });
    void pruneCanvasTasks(p.id).catch(() => undefined);
    return reply.code(201).send({ task });
  });

  app.post("/api/projects/:id/canvas-tasks/:taskId/claim", async (request, reply) => {
    const p = taskParamsSchema.parse(request.params);
    const user = await deps.authorize(request, reply, p.id);
    if (!user) return;
    const task = await claimCanvasTask(p.id, p.taskId, user.actorId ?? user.id);
    if (!task) {
      return reply.code(409).send({
        error: "Задача из канваса уже передана в другой чат или не найдена.",
        code: "CANVAS_TASK_UNAVAILABLE",
      });
    }
    return { task };
  });
}
