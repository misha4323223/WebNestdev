/**
 * Длинное техническое задание не теряется в обрезке контекста.
 *
 * Пользователь вставляет ТЗ на десятки тысяч знаков, а `trimMessagesToBudget` при нехватке места
 * оставляет от сообщения первые 12 000 и последние 3 000 знаков. Середина — обычно самые точные
 * требования — исчезала молча: модель её не видела, пользователь об этом не узнавал.
 *
 * Здесь полный текст один раз дописывается в `.nestdev/SPEC.md` проекта, а в контекст идёт начало,
 * хвост и путь к файлу. Файл лежит рядом с проектом, но не является его частью: из zip и холодного
 * архива он исключён (`storage/zip.ts`, `storage/project-archive.ts`), на публикацию точка-имена
 * не попадают.
 */
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { ChatMessage } from "../types.js";

export const SPEC_DIR = ".nestdev";
export const SPEC_PATH = ".nestdev/SPEC.md";
/** Порог совпадает с пределом одного сообщения в `context-budget.ts`. */
export const SPEC_MESSAGE_CHARS = 12_000;
/** Сколько знаков начала и хвоста остаётся в контексте. */
export const SPEC_HEAD_CHARS = 6_000;
export const SPEC_TAIL_CHARS = 3_000;

const HEADER = "# Полные технические задания";

/** Сообщение длиннее предела: его середина не поместится в контекст. */
export function isLongSpec(text: string): boolean {
  return text.trim().length > SPEC_MESSAGE_CHARS;
}

/** Запись с датой и временем UTC: старое ТЗ остаётся, новое дописывается ниже. */
export function specEntry(text: string, at: Date): string {
  const stamp = at.toISOString().slice(0, 16).replace("T", " ") + " UTC";
  return "\n## ТЗ от " + stamp + "\n\n" + text.trim() + "\n";
}

/**
 * Дописывает ТЗ в `.nestdev/SPEC.md` и возвращает путь. Повтор того же текста не дублируется:
 * возобновлённый запуск присылает ту же историю, а файл должен остаться читаемым.
 */
export async function appendSpec(root: string, text: string, at: Date): Promise<string> {
  const value = text.trim();
  if (!value) return SPEC_PATH;
  const dir = path.join(root, SPEC_DIR);
  const file = path.join(dir, "SPEC.md");
  await mkdir(dir, { recursive: true });
  const existing = await readFile(file, "utf8").catch(() => "");
  const marker = value.slice(0, 200);
  if (existing.includes(marker)) return SPEC_PATH;
  const entry = existing.trim() ? specEntry(value, at) : HEADER + "\n" + specEntry(value, at);
  await appendFile(file, entry, "utf8");
  return SPEC_PATH;
}

/**
 * Текст для контекста: начало, хвост и путь. Длина заведомо ниже порога обрезки, поэтому
 * `trimMessagesToBudget` это сообщение уже не трогает.
 */
export function specPromptText(text: string): string {
  const value = text.trim();
  const head = value.slice(0, SPEC_HEAD_CHARS);
  const tail = value.slice(-SPEC_TAIL_CHARS);
  return head +
    "\n\n[…середина ТЗ не в контексте, чтобы не вытеснить историю…]\n\n" +
    "Полный текст: " + SPEC_PATH + " — прочитай его через fs.read (или найди нужный пункт через " +
    "fs.grep), если требования из середины ещё не выполнены.\n\n[…]\n\n" +
    tail;
}

/** Заменяет текст последнего сообщения пользователя, не меняя остальные сообщения. */
export function replaceLastUserMessage(messages: ChatMessage[], content: string): ChatMessage[] {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role !== "user") continue;
    const next = messages.slice();
    next[index] = { ...messages[index], content };
    return next;
  }
  return messages;
}
