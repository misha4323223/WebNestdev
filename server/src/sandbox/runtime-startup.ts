import path from "node:path";
import { sandboxRootDir } from "./config.js";
import { ensureRuntimeDir } from "./runtime-dirs.js";

/**
 * Временные каталоги платформы создаются при старте сервера, а не первым предпросмотром.
 *
 * `.secret-runtime` (env-файлы предпросмотра) и `.secret-runtime-ca` (публичный CA клиентской
 * базы) лежат рядом с рабочими каталогами, потому что их монтирует Docker — в том числе на
 * другой ноде, где работает предпросмотр проекта. Переносить их на локальный диск нельзя:
 * источник bind-mount должен быть виден на той машине, где запускается контейнер.
 *
 * Владеть ими должна платформа: каталог, созданный внешним процессом от root, API (uid 1000) не
 * откроет — `mkdir` внутри падает `EACCES`, и предпросмотр умирает до первого байта кода. Здесь
 * каталоги создаются заранее, с владельцем uid 1000 и правами 775. Если родитель уже испорчен
 * (`root:root` от старого запуска), API не может его починить: это делает host-таймер
 * `webnestdev-sandbox-ownership`, который теперь ставит каждая выкатка. Ошибка подготовки не
 * валит старт сервера — она называет причину и команду проверки.
 */
export const PLATFORM_RUNTIME_DIRS = [".secret-runtime", ".secret-runtime-ca"] as const;

export async function prepareRuntimeDirs(
  root: string = sandboxRootDir(),
  log: (line: string) => void = console.log,
): Promise<{ created: string[]; failed: Array<{ path: string; error: string }> }> {
  const created: string[] = [];
  const failed: Array<{ path: string; error: string }> = [];
  for (const name of PLATFORM_RUNTIME_DIRS) {
    const dir = path.join(root, name);
    try {
      await ensureRuntimeDir(dir);
      created.push(dir);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failed.push({ path: dir, error: message });
      log("[runtime-dirs] " + dir + " не подготовлен: " + message);
    }
  }
  if (created.length) log("[runtime-dirs] временные каталоги готовы: " + created.join(", "));
  return { created, failed };
}
