import { createHash } from "node:crypto";
import type { PlatformErrorArea } from "./types.js";

/**
 * Очистка текста отчёта перед записью в админское хранилище.
 *
 * Отчёт уходит с сервера в удалённую админку, поэтому пароли, токены, строки подключения,
 * Cookie и почта не должны попасть туда даже по ошибке модели. Это не полноценный DLP, а
 * разумный минимум для самых частых форм секретов; агент дополнительно обязан не присылать
 * секреты по правилу в промпте.
 */

const REDACTED = "[скрыто]";

export function redactSensitiveText(value: unknown, max = 4000): string {
  let text = typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
  text = text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ");

  // Приватные ключи и JWT вырезаем целиком: в них слишком много случайных символов.
  text = text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, REDACTED);
  text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, REDACTED);

  // Учётные данные внутри URL: scheme://user:password@host.
  text = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, "$1" + REDACTED + "@");

  // Заголовки авторизации и Cookie.
  text = text.replace(
    /\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key)(\s*[:=]\s*)(?:bearer\s+|basic\s+)?[^\s,;]+/gi,
    "$1$2" + REDACTED,
  );
  text = text.replace(/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, REDACTED);

  // Присваивания и поля JSON с чувствительными именами: password=..., "token": "..." и т.п.
  text = text.replace(
    /\b([a-z0-9_.-]*(?:api[_-]?key|apikey|token|secret|password|passwd|pwd|private[_-]?key|access[_-]?key|connection[_-]?string|database[_-]?url|dsn|session[_-]?id)[a-z0-9_.-]*)(["']?\s*[:=]\s*["']?)([^\s"',;}\]\r\n]{3,})/gi,
    "$1$2" + REDACTED,
  );

  // Известные форматы токенов.
  text = text.replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/g, REDACTED);
  text = text.replace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{12,}\b/g, REDACTED);
  text = text.replace(/\b(?:xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b/g, REDACTED);

  // Почта в тексте ошибки не нужна: админ видит id аккаунта, а почта — персональные данные.
  text = text.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email]");

  text = text.trim();
  if (text.length > max) text = text.slice(0, max - 1).trimEnd() + "…";
  return text;
}

/**
 * Нормализация для отпечатка: одна и та же поломка с разными id, числами, URL и цитатами
 * должна попадать в одну группу. Текст не хранится — только sha256 от нормализованной формы.
 */
export function normalizeFingerprintText(value: string, max = 180): string {
  const text = redactSensitiveText(value, 4000)
    .toLowerCase()
    .replace(/\bhttps?:\/\/\S+/g, " url ")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, " id ")
    .replace(/\b[0-9a-f]{12,}\b/g, " id ")
    .replace(/["'`«»][^"'`«»\n]{1,120}["'`«»]/g, " ")
    .replace(/\b\d+(?:[.,:/-]\d+)*\b/g, " # ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return text.slice(0, max);
}

export function platformErrorFingerprint(input: {
  area: PlatformErrorArea | string;
  tool?: string;
  summary: string;
  actual?: string;
}): string {
  const normalized =
    normalizeFingerprintText(input.summary) ||
    normalizeFingerprintText(input.actual ?? "") ||
    "untitled";
  return createHash("sha256")
    .update(input.area + "|" + (input.tool ?? "").trim().toLowerCase() + "|" + normalized)
    .digest("hex");
}

/** Первая содержательная строка как короткий заголовок для списка админки. */
export function reportTitleFromText(value: unknown, max = 180): string {
  const text = redactSensitiveText(value, 4000)
    .split("\n")
    .map(line => line.trim())
    .find(Boolean) ?? "Ошибка платформы";
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}
