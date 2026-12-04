import path from "node:path";
import type { WriterAssignment, WriterRequest } from "../../types.js";

/**
 * Multi-writer validation. A delegation is only safe when every file has exactly one owner:
 * writers run with separate contexts, and the only thing that keeps them from overwriting each
 * other is a scope checked before every write. This module owns that rule.
 *
 * It is pure: the tool and the runner both call it, so the same check protects the model's input
 * and the calls the model makes inside a writer.
 */
export const MIN_WRITERS = 2;
export const MAX_WRITERS = 3;
export const MAX_WRITER_FILES = 24;
export const MAX_WRITER_TASK_CHARS = 4_000;
export const MAX_WRITER_INSTRUCTIONS_CHARS = 2_000;
export const MAX_WRITER_TITLE_CHARS = 160;

export const WRITER_WRITE_TOOLS = ["fs.write", "fs.edit"] as const;
export const WRITER_READ_TOOLS = [
  "project.list_files",
  "project.stat",
  "fs.list",
  "fs.read",
  "fs.grep",
  "fs.outline",
  "git.status",
  "git.diff",
] as const;
export const WRITER_TOOL_NAMES = [...WRITER_READ_TOOLS, ...WRITER_WRITE_TOOLS] as const;

const WRITE_TOOLS = new Set<string>(WRITER_WRITE_TOOLS);
const READ_TOOLS = new Set<string>(WRITER_READ_TOOLS);

/**
 * A path a writer may name. Only project-relative files are accepted: an absolute path, a path
 * that escapes the project (`..`) or an empty value is refused before any tool sees it. The same
 * normalization is used for the assignment and for a call, so `./src/a.ts` and `src/a.ts` are one
 * file and `src/../a.ts` is `a.ts`, not a way around the scope.
 */
export function normalizeWriterPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/\\/g, "/");
  if (!text || text.includes("\0")) return null;
  const normalized = path.posix.normalize(text.replace(/^\.\//, ""));
  if (
    !normalized ||
    normalized === "." ||
    normalized.startsWith("/") ||
    normalized === ".." ||
    normalized.startsWith("../")
  ) {
    return null;
  }
  return normalized;
}

function text(value: unknown, field: string, max: number, required: boolean) {
  if (value === undefined || value === null) {
    if (required) throw new Error("agent.delegate: поле «" + field + "» обязательно.");
    return "";
  }
  if (typeof value !== "string") throw new Error("agent.delegate: поле «" + field + "» должно быть строкой.");
  const normalized = value.trim();
  if (required && !normalized) throw new Error("agent.delegate: поле «" + field + "» не может быть пустым.");
  if (normalized.length > max) {
    throw new Error("agent.delegate: поле «" + field + "» длиннее " + max + " символов.");
  }
  return normalized;
}

/**
 * Normalizes `{task, assignments}` and refuses an ambiguous split. Two writers editing one file
 * is the exact case the multi-writer layer cannot merge, so it is rejected up front instead of
 * discovered after both have written.
 */
export function normalizeWriterRequest(input: unknown): WriterRequest {
  const value = input && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
  const task = text(value.task, "task", MAX_WRITER_TASK_CHARS, true);
  const raw = Array.isArray(value.assignments)
    ? value.assignments
    : Array.isArray(input)
      ? input
      : null;
  if (!raw) throw new Error("agent.delegate: передайте {task, assignments:[…]}.");
  if (raw.length < MIN_WRITERS || raw.length > MAX_WRITERS) {
    throw new Error(
      "agent.delegate: нужно от " + MIN_WRITERS + " до " + MAX_WRITERS + " исполнителей, получено " + raw.length + ".",
    );
  }
  const assignments: WriterAssignment[] = [];
  const owners = new Map<string, string>();
  for (const [index, entry] of raw.entries()) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("agent.delegate: исполнитель " + (index + 1) + " должен быть объектом.");
    }
    const item = entry as Record<string, unknown>;
    const title = text(item.title, "title", MAX_WRITER_TITLE_CHARS, true);
    const instructions = text(item.instructions, "instructions", MAX_WRITER_INSTRUCTIONS_CHARS, true);
    const rawFiles = typeof item.files === "string" ? [item.files] : item.files;
    if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
      throw new Error("agent.delegate: у исполнителя «" + title + "» нужен непустой список files.");
    }
    if (rawFiles.length > MAX_WRITER_FILES) {
      throw new Error("agent.delegate: у исполнителя «" + title + "» больше " + MAX_WRITER_FILES + " файлов.");
    }
    const files: string[] = [];
    for (const rawFile of rawFiles) {
      const file = normalizeWriterPath(rawFile);
      if (!file) {
        throw new Error(
          "agent.delegate: у исполнителя «" + title + "» путь «" + String(rawFile) + "» не является файлом внутри проекта.",
        );
      }
      if (!files.includes(file)) files.push(file);
    }
    for (const file of files) {
      const owner = owners.get(file);
      if (owner) {
        throw new Error(
          "agent.delegate: файл «" + file + "» назначен двум исполнителям («" + owner + "» и «" + title + "»). " +
            "У каждого файла должен быть один владелец; разделите работу иначе.",
        );
      }
      owners.set(file, title);
    }
    assignments.push({ title, files, instructions });
  }
  return { task, assignments };
}

export type WriterCallVerdict = { allowed: true } | { allowed: false; reason: string };

/**
 * Whether one call is inside a writer's scope. Reads are allowed anywhere in the project: a
 * writer needs context, and reading cannot damage another owner's work. Writes are allowed only
 * for the exact files of the assignment; everything else — shell, installs, network, git — is
 * refused with an explanation the writer can act on.
 */
export function allowedWriterCall(assignment: WriterAssignment, name: string, input: unknown): WriterCallVerdict {
  if (READ_TOOLS.has(name)) return { allowed: true };
  if (!WRITE_TOOLS.has(name)) {
    return {
      allowed: false,
      reason:
        "Инструмент «" + name + "» недоступен исполнителю. Разрешены чтение проекта и правка только своих файлов; " +
        "команды, установка пакетов, сеть и git — нет. Это часть работы главного агента.",
    };
  }
  const value = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const file = normalizeWriterPath(value.path);
  if (!file) {
    return { allowed: false, reason: "У «" + name + "» нужен относительный путь к файлу в поле path." };
  }
  if (!assignment.files.includes(file)) {
    return {
      allowed: false,
      reason:
        "Файл «" + file + "» не входит в область исполнителя «" + assignment.title + "». Разрешены: " +
        assignment.files.join(", ") + ". Остальные файлы принадлежат другим исполнителям или главному агенту.",
    };
  }
  return { allowed: true };
}
