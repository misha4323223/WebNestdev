import { mkdir } from "node:fs/promises";
import path from "node:path";
import { openDirForSandbox } from "./permissions.js";

/**
 * Временные каталоги платформы рядом с рабочими областями: `.secret-runtime` (env-файлы
 * предпросмотра) и `.secret-runtime-ca` (публичный CA клиентской базы).
 *
 * Каталог проекта внутри них создаёт сам API до `docker run`. Если родительского каталога нет,
 * `mkdir(<родитель>/<проект>, {recursive:true})` падает на правах родителя, а текст ошибки
 * называет только каталог проекта: выглядит так, будто сломан предпросмотр, хотя дело в правах
 * на уровень выше. Поэтому здесь:
 *
 *  - родительский каталог создаётся сам, если его нет (нода без `sandbox-ownership.sh`);
 *  - EACCES/EPERM превращается в ошибку с фактическим uid процесса API, путём и командой
 *    проверки, а не в голый `permission denied, mkdir`.
 *
 * Каталог принадлежит процессу API и открыт для uid 1000, поэтому контейнер проекта читает файл
 * по bind-mount, а следующий запуск API снова может писать в свой каталог.
 */

function permissionError(dir: string, root: string, code: string) {
  const uid = process.getuid?.() ?? "?";
  const gid = process.getgid?.() ?? "?";
  return new Error(
    "Нет прав на временный каталог " + dir + ": " + root +
      " недоступен процессу API (uid " + uid + ", gid " + gid + ", " + code + "). " +
      "Каталог должен принадлежать uid 1000:gid 1000 с правами 775 — на ноде это делает " +
      "deploy/ha/sandbox-ownership.sh, таймер webnestdev-sandbox-ownership " +
      "(проверка: systemctl is-active webnestdev-sandbox-ownership.timer). " +
      "Пока права не исправлены, предпросмотр и клиентская база не запускаются.",
  );
}

/** Создаёт каталог вместе с родителем и объясняет отказ по правам. Возвращает тот же путь. */
export async function ensureRuntimeDir(dir: string) {
  const root = path.dirname(dir);
  try {
    await mkdir(root, { recursive: true });
    // Родитель мог достаться root:root от Docker: открываем его до создания проекта, иначе
    // следующий вызов упадёт на том же месте.
    await openDirForSandbox(root);
    await mkdir(dir, { recursive: true });
    await openDirForSandbox(dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "ошибка";
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
      throw permissionError(dir, root, code);
    }
    throw error;
  }
  return dir;
}
