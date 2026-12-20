import { apiJson } from "./api";
import type { CanvasSelection, CanvasTask } from "./canvas-types";

/** Ожидающие задачи канваса: рабочая область забирает их при открытии и по событию `canvas.task`. */
export const listPendingCanvasTasks = (projectId: string) =>
  apiJson<{ tasks: CanvasTask[] }>("/api/projects/" + encodeURIComponent(projectId) + "/canvas-tasks?status=pending");

/** Создать задачу из выделения. Сервер сам снимет участок и соберёт текст для агента. */
export const createCanvasTask = (projectId: string, body: { comment: string; selection: CanvasSelection }) =>
  apiJson<{ task: CanvasTask }>("/api/projects/" + encodeURIComponent(projectId) + "/canvas-tasks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** Забрать задачу в этот чат: второй чат получит отказ, и задача не вставится дважды. */
export const claimCanvasTask = (projectId: string, taskId: string) =>
  apiJson<{ task: CanvasTask }>(
    "/api/projects/" + encodeURIComponent(projectId) + "/canvas-tasks/" + encodeURIComponent(taskId) + "/claim",
    { method: "POST" },
  );
