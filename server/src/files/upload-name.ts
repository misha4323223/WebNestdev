/**
 * Имя файла из загрузки чата: только простое имя, без путей, перехода вверх и скрытых имён.
 * Проверка строгая: раньше «testdir/x» молча превращался в «x», а неожиданные имена роняли
 * обработчик. Теперь такие запросы получают понятный 400 до любых операций с диском.
 */
export function isInvalidUploadName(name: string): boolean {
  const value = name.trim();
  if (!value) return true;
  if (value.includes("/") || value.includes("\\")) return true;
  if (value.includes("..")) return true;
  if (value.startsWith(".")) return true;
  return /[\x00-\x1f\x7f]/.test(value);
}
