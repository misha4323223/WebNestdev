import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { getTable, isPostgresEnabled, ydbQuery } from "../storage/pg.js";
import type { CanvasScreenshot, CanvasSelection, CanvasTask, CanvasTaskStatus } from "./types.js";

/**
 * Хранилище задач канваса.
 *
 * В production это таблица `project_canvas_tasks` в общей базе: задачу создаёт вкладка
 * канваса, а забирает рабочая область, и между ними может быть перезагрузка. В JSON-режиме
 * (разработка и тесты) — файл в `WEBNESTDEV_DATA_DIR/canvas/tasks.json`.
 */

function rootDir(): string {
  return process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev");
}

function tasksFile(): string {
  return path.join(rootDir(), "canvas", "tasks.json");
}

async function readJsonArray(): Promise<CanvasTask[]> {
  try {
    const parsed = JSON.parse(await readFile(tasksFile(), "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as CanvasTask[]) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    console.warn("[canvas] не удалось прочитать файл задач", error);
    return [];
  }
}

async function writeJsonArray(value: CanvasTask[]): Promise<void> {
  const file = tasksFile();
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(temp, file);
}

type TaskRow = {
  id: string;
  project_id: string;
  created_at: string;
  created_by: string;
  created_by_email: string;
  status: string;
  claimed_by: string;
  claimed_at: string;
  comment: string;
  selection_json: string;
  screenshot_json: string;
  prompt: string;
};

function parseSelection(raw: string): CanvasSelection {
  try {
    const parsed = JSON.parse(raw) as Partial<CanvasSelection>;
    return {
      kind: parsed.kind === "area" ? "area" : "element",
      label: typeof parsed.label === "string" ? parsed.label : "",
      selector: typeof parsed.selector === "string" ? parsed.selector : "",
      text: typeof parsed.text === "string" ? parsed.text : "",
      html: typeof parsed.html === "string" ? parsed.html : "",
      styles: typeof parsed.styles === "string" ? parsed.styles : "",
      rect: parsed.rect ?? { x: 0, y: 0, width: 0, height: 0 },
      page: parsed.page ?? { path: "/", search: "", scrollX: 0, scrollY: 0, width: 1280, height: 800 },
      elements: Array.isArray(parsed.elements) ? parsed.elements.filter((item): item is string => typeof item === "string") : [],
    };
  } catch {
    return {
      kind: "element",
      label: "",
      selector: "",
      text: "",
      html: "",
      styles: "",
      rect: { x: 0, y: 0, width: 0, height: 0 },
      page: { path: "/", search: "", scrollX: 0, scrollY: 0, width: 1280, height: 800 },
      elements: [],
    };
  }
}

function parseScreenshot(raw: string): CanvasScreenshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CanvasScreenshot>;
    if (typeof parsed.path === "string" && typeof parsed.url === "string") return { path: parsed.path, url: parsed.url };
  } catch {
    // битый снимок не должен ломать задачу
  }
  return null;
}

function taskFromRow(row: TaskRow): CanvasTask {
  return {
    id: row.id,
    projectId: row.project_id,
    createdAt: row.created_at,
    createdBy: { id: row.created_by, email: row.created_by_email },
    status: row.status === "claimed" ? "claimed" : "pending",
    claimedBy: row.claimed_by || null,
    claimedAt: row.claimed_at || null,
    comment: row.comment,
    selection: parseSelection(row.selection_json),
    screenshot: parseScreenshot(row.screenshot_json),
    prompt: row.prompt,
  };
}

export async function createCanvasTask(input: {
  projectId: string;
  createdBy: { id: string; email: string };
  comment: string;
  selection: CanvasSelection;
  screenshot: CanvasScreenshot | null;
  prompt: string;
  now?: string;
}): Promise<CanvasTask> {
  const task: CanvasTask = {
    id: randomUUID(),
    projectId: input.projectId,
    createdAt: input.now ?? new Date().toISOString(),
    createdBy: input.createdBy,
    status: "pending",
    claimedBy: null,
    claimedAt: null,
    comment: input.comment,
    selection: input.selection,
    screenshot: input.screenshot,
    prompt: input.prompt,
  };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("project_canvas_tasks"))}
        (id, project_id, created_at, created_by, created_by_email, status, claimed_by, claimed_at,
         comment, selection_json, screenshot_json, prompt)
      VALUES (${task.id}, ${task.projectId}, ${task.createdAt}, ${task.createdBy.id}, ${task.createdBy.email},
        ${task.status}, '', '', ${task.comment}, ${JSON.stringify(task.selection)},
        ${task.screenshot ? JSON.stringify(task.screenshot) : ""}, ${task.prompt})
    `;
    return task;
  }
  const all = await readJsonArray();
  all.push(task);
  await writeJsonArray(all);
  return task;
}

export async function listCanvasTasks(
  projectId: string,
  options: { status?: CanvasTaskStatus; limit?: number } = {},
): Promise<CanvasTask[]> {
  const status = options.status ?? "pending";
  const limit = Math.min(50, Math.max(1, options.limit ?? 20));
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<TaskRow[]>`
      SELECT id, project_id, created_at, created_by, created_by_email, status, claimed_by, claimed_at,
             comment, selection_json, screenshot_json, prompt
      FROM ${sql.identifier(getTable("project_canvas_tasks"))}
      WHERE project_id = ${projectId} AND status = ${status}
      ORDER BY created_at ASC
      LIMIT ${limit}
    `;
    return rows.map(taskFromRow);
  }
  const all = await readJsonArray();
  return all
    .filter(task => task.projectId === projectId && task.status === status)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(0, limit);
}

/** Задача достаётся одному чату: повторный запрос получает `null`. */
export async function claimCanvasTask(
  projectId: string,
  taskId: string,
  userId: string,
  now: string = new Date().toISOString(),
): Promise<CanvasTask | null> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<TaskRow[]>`
      UPDATE ${sql.identifier(getTable("project_canvas_tasks"))}
      SET status = 'claimed', claimed_by = ${userId}, claimed_at = ${now}
      WHERE project_id = ${projectId} AND id = ${taskId} AND status = 'pending'
      RETURNING id, project_id, created_at, created_by, created_by_email, status, claimed_by, claimed_at,
                comment, selection_json, screenshot_json, prompt
    `;
    return rows[0] ? taskFromRow(rows[0]) : null;
  }
  const all = await readJsonArray();
  const task = all.find(item => item.projectId === projectId && item.id === taskId);
  if (!task || task.status !== "pending") return null;
  task.status = "claimed";
  task.claimedBy = userId;
  task.claimedAt = now;
  await writeJsonArray(all);
  return task;
}

/** Убирает задачи проекта при его удалении и старые задачи, чтобы файл не рос бесконечно. */
export async function removeProjectCanvasTasks(projectId: string): Promise<void> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`DELETE FROM ${sql.identifier(getTable("project_canvas_tasks"))} WHERE project_id = ${projectId}`;
    return;
  }
  const all = await readJsonArray();
  const next = all.filter(task => task.projectId !== projectId);
  if (next.length !== all.length) await writeJsonArray(next);
}

export async function pruneCanvasTasks(projectId: string, olderThanMs = 7 * 24 * 60 * 60 * 1000, now = Date.now()): Promise<void> {
  const cutoff = new Date(now - olderThanMs).toISOString();
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      DELETE FROM ${sql.identifier(getTable("project_canvas_tasks"))}
      WHERE project_id = ${projectId} AND created_at < ${cutoff}
    `;
    return;
  }
  const all = await readJsonArray();
  const next = all.filter(task => task.projectId !== projectId || task.createdAt >= cutoff);
  if (next.length !== all.length) await writeJsonArray(next);
}
