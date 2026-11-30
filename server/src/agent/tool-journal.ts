import type { WorkingMemory } from "./working-memory.js";
import { recordWorkingFailure, recordWorkingRead, setWorkingMoment } from "./working-memory.js";

/**
 * Журнал запуска, который рантайм собирает сам из результатов инструментов.
 *
 * Зачем: обрезка контекста выбрасывает результаты, а заметка на месте среза хранит 180 символов
 * сути на результат и всего 800 символов на весь список. Дольше всего живут не эти строки, а
 * факты: какой файл уже прочитан и в каких строках что лежит, что пробовали и почему не вышло,
 * на чём остановились. Такие факты рантайм знает без модели — из аргументов и ответа самого
 * инструмента, поэтому здесь нет ни одного дополнительного запроса.
 *
 * Блок живёт в рабочей памяти, то есть в конце промпта и обновляется заменой. Начало запроса
 * (системный промпт и контекст проекта) при этом не меняется, и кэш префикса на провайдере
 * продолжает работать.
 */

const MAX_HINT_CHARS = 120;
const MAX_REASON_CHARS = 140;
const MAX_MOMENT_CHARS = 160;
const MAX_SIGNATURES = 4;

/** Сигнатуры, по которым видно, что в файле: имени функции обычно достаточно. */
const SIGNATURE_PATTERNS: RegExp[] = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|function)/,
  /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/,
  /^\s*def\s+([A-Za-z_]\w*)\s*\(/,
  /^\s*class\s+([A-Za-z_]\w*)\s*[:(]/,
];

function oneLine(value: string, limit: number) {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > limit ? text.slice(0, limit - 1) + "…" : text;
}

/** Имена функций и классов из уже прочитанного окна — без второго вызова fs.outline. */
export function signaturesOf(content: string): string {
  const names: string[] = [];
  for (const line of content.split("\n")) {
    for (const pattern of SIGNATURE_PATTERNS) {
      const match = line.match(pattern);
      if (!match) continue;
      const name = match[1];
      if (name && !names.includes(name)) names.push(name);
      break;
    }
    if (names.length >= MAX_SIGNATURES) break;
  }
  return names.join(", ");
}

/** Что осталось от чтения в виде факта: путь, диапазон и сигнатуры (или начало строки). */
export function describeRead(output: unknown): { path: string; range: string; hint: string } | null {
  if (!output || typeof output !== "object") return null;
  const value = output as Record<string, unknown>;
  const path = typeof value.path === "string" ? value.path : "";
  if (!path) return null;
  if (value.binary === true) {
    return { path, range: "двоичный файл", hint: typeof value.bytes === "number" ? value.bytes + " Б" : "" };
  }
  const content = typeof value.content === "string" ? value.content : "";
  const totalLines = typeof value.totalLines === "number" ? value.totalLines : null;
  const lineStart = typeof value.lineStart === "number" ? value.lineStart : null;
  const lineEnd = typeof value.lineEnd === "number" ? value.lineEnd : null;
  const range = totalLines !== null && lineStart !== null && lineEnd !== null
    ? "строки " + lineStart + "–" + lineEnd + " из " + totalLines
    : "первые " + (content.length ? content.length : 0) + " символов";
  const signatures = content ? signaturesOf(content) : "";
  const hint = signatures || oneLine(content, MAX_HINT_CHARS);
  return { path, range, hint: oneLine(hint, MAX_HINT_CHARS) };
}

function targetOf(args: Record<string, unknown> | undefined) {
  if (!args) return "";
  for (const key of ["path", "command", "to", "url", "route", "query"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return oneLine(value, 80);
  }
  return "";
}

/** Причина отказа: сначала явное поле, потом хвост stderr — читать весь лог модели незачем. */
export function failureReasonOf(output: unknown): string {
  if (!output || typeof output !== "object") return "";
  const value = output as Record<string, unknown>;
  for (const key of ["error", "reason"]) {
    const text = value[key];
    if (typeof text === "string" && text.trim()) return oneLine(text, MAX_REASON_CHARS);
  }
  const stderr = typeof value.stderr === "string" ? value.stderr : "";
  const line = stderr.split("\n").map(item => item.trim()).filter(Boolean).at(-1);
  if (line) return oneLine(line, MAX_REASON_CHARS);
  const stdout = typeof value.stdout === "string" ? value.stdout : "";
  const last = stdout.split("\n").map(item => item.trim()).filter(Boolean).at(-1);
  return last ? oneLine(last, MAX_REASON_CHARS) : "";
}

function failed(output: unknown) {
  if (!output || typeof output !== "object") return false;
  const value = output as Record<string, unknown>;
  return value.ok === false || (typeof value.exitCode === "number" && value.exitCode !== 0);
}

/**
 * Одна запись в журнал по результату вызова. Чтение даёт путь, диапазон и сигнатуры; неуспешный
 * вызов — строку «что и почему»; любой вызов обновляет «последнее действие».
 */
export function journalToolResult(memory: WorkingMemory, name: string, args: Record<string, unknown> | undefined, output: unknown) {
  setWorkingMoment(memory, oneLine(name + " " + targetOf(args), MAX_MOMENT_CHARS));
  if (name === "fs.read") {
    const read = describeRead(output);
    if (read) recordWorkingRead(memory, read);
    return;
  }
  if (failed(output)) {
    recordWorkingFailure(memory, {
      action: oneLine(name + " " + targetOf(args), MAX_MOMENT_CHARS),
      reason: failureReasonOf(output) || "без пояснения",
    });
  }
}

/** Исключение инструмента — тоже «не получилось», и модель не должна повторять тот же вызов. */
export function journalToolError(memory: WorkingMemory, name: string, args: Record<string, unknown> | undefined, message: string) {
  setWorkingMoment(memory, oneLine(name + " " + targetOf(args), MAX_MOMENT_CHARS));
  recordWorkingFailure(memory, {
    action: oneLine(name + " " + targetOf(args), MAX_MOMENT_CHARS),
    reason: oneLine(message, MAX_REASON_CHARS) || "без пояснения",
  });
}
