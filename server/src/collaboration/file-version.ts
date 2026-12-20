import { createHash } from "node:crypto";

/**
 * Версия файла — хеш его содержимого. Не зависит от часов, ноды или истории:
 * при совпадении версий файл не менялся, при расхождении сохранение отклоняется
 * с кодом FILE_CHANGED и клиент может показать конфликт и перечитать файл.
 */
export function fileVersion(content: Buffer | string): string {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}
