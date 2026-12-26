import { constants } from "node:fs";
import type { Dirent } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, rm, rmdir, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

/**
 * Пути проекта приходят от агента и от пользователя, а внутри проекта может лежать
 * символическая ссылка на что угодно: `node_modules/.bin`, распакованный архив, сам агент.
 * Лексическая проверка («начинается с корня песочницы») такую ссылку пропускает, а `readFile`
 * и `writeFile` идут по ней к файлу соседнего проекта или к `/etc`. Поэтому каждая операция
 * ниже сначала приводит путь к реальному (без ссылок) и только потом трогает файл; запись
 * дополнительно открывается с `O_NOFOLLOW`, а открытый дескриптор проверяется через
 * `/proc/self/fd`, чтобы подмена ссылки между проверкой и открытием не осталась незамеченной.
 *
 * На Linux каталоги вдоль пути удерживаются открытыми дескрипторами: запись, удаление и
 * переименование идут не по исходному пути, а через `/proc/self/fd/<fd родителя>/<имя>`.
 * Подмена каталога на ссылку после проверки поэтому не перенаправит операцию: дескриптор
 * по-прежнему смотрит на проверенный inode. Файл при записи не очищается флагом `O_TRUNC` до
 * проверки — сначала проверяется открытый дескриптор, и только потом выполняется `truncate(0)`.
 */

// O_NONBLOCK не даёт открытию и чтению именованного канала (FIFO) из проекта зависнуть.
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
// Без O_TRUNC: файл очищается только после проверки открытого дескриптора.
const WRITE_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const PINNED_DIRS = process.platform === "linux";

function inside(root: string, candidate: string) {
  return candidate === root || candidate.startsWith(root + path.sep);
}

/** Быстрая лексическая проверка: отсекает `..` до любого обращения к диску. */
export function assertInsideSandbox(root: string, candidate: string) {
  const safeRoot = path.resolve(root);
  const target = path.resolve(candidate);
  if (!inside(safeRoot, target)) throw new Error("Путь выходит за пределы песочницы");
  return target;
}

async function statOrNull(target: string) {
  try {
    return await lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Реальный путь уже существующего объекта. `realpath` раскрывает все ссылки, после чего
 * результат сравнивается с реальным корнем песочницы — ссылка наружу отвергается целиком.
 */
export async function resolveInsideSandbox(root: string, candidate: string) {
  const safeRoot = await realpath(root);
  const lexical = assertInsideSandbox(root, candidate);
  const resolved = await realpath(lexical);
  if (!inside(safeRoot, resolved)) throw new Error("Путь выходит за пределы песочницы");
  return resolved;
}

type ParentRef = {
  /** Открытый родительский каталог на Linux: его нельзя подменить по пути. */
  dir: FileHandle | null;
  /** Реальный путь родительского каталога. */
  dirPath: string;
  name: string;
};

function fdEntryPath(dir: FileHandle, name?: string) {
  return "/proc/self/fd/" + dir.fd + (name === undefined ? "" : "/" + name);
}

function entryPath(ref: ParentRef) {
  return ref.dir ? fdEntryPath(ref.dir, ref.name) : path.join(ref.dirPath, ref.name);
}

async function closeParent(ref: ParentRef) {
  if (ref.dir) await ref.dir.close().catch(() => undefined);
}

/** Проверенные компоненты пути: каталоги от корня и имя последнего элемента. */
function relativeSegments(root: string, candidate: string) {
  const safeRoot = path.resolve(root);
  const lexical = assertInsideSandbox(root, candidate);
  const relative = path.relative(safeRoot, lexical);
  const segments = relative.split(path.sep).filter(segment => segment && segment !== ".");
  const name = segments.pop();
  if (!name || name === "." || name === "..") throw new Error("Нельзя изменить корень песочницы");
  if (segments.some(segment => segment === "..")) throw new Error("Путь выходит за пределы песочницы");
  return { segments, name };
}

/** Запасной путь для систем без `/proc/self/fd`: проверка по компонентам, без удержания дескрипторов. */
async function openParentByPath(root: string, candidate: string, create: boolean): Promise<ParentRef> {
  const safeRoot = await realpath(root);
  const { segments, name } = relativeSegments(root, candidate);
  let current = safeRoot;
  for (const segment of segments) {
    const next = path.join(current, segment);
    const info = await statOrNull(next);
    if (!info) {
      if (!create) return { dir: null, dirPath: next, name };
      try {
        await mkdir(next, { mode: 0o777 });
      } catch (error) {
        // Параллельная запись могла создать тот же каталог; ссылку на его месте не принимаем.
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const raced = await statOrNull(next);
        if (!raced || raced.isSymbolicLink() || !raced.isDirectory()) throw error;
      }
      current = next;
      continue;
    }
    if (info.isSymbolicLink()) throw new Error("Символическая ссылка внутри проекта указывает за его пределы");
    if (!info.isDirectory()) throw new Error("Часть пути не является каталогом");
    current = next;
  }
  return { dir: null, dirPath: current, name };
}

/**
 * Открывает дочерний каталог через `/proc/self/fd` уже открытого родителя: подмена
 * родителя по исходному пути ни на что не влияет. Ссылка и файл вместо каталога отвергаются.
 */
async function openDirEntry(entry: string, create: boolean): Promise<FileHandle | null> {
  try {
    return await open(entry, DIR_FLAGS);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      if (!create) return null;
      try {
        await mkdir(entry, { mode: 0o777 });
      } catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST") throw mkdirError;
      }
    } else if (code === "ELOOP" || code === "ENOTDIR") {
      const info = await statOrNull(entry);
      if (info?.isSymbolicLink()) throw new Error("Символическая ссылка внутри проекта указывает за его пределы");
      if (info && !info.isDirectory()) throw new Error("Часть пути не является каталогом");
      if (!info) return null;
    } else {
      throw error;
    }
    return await open(entry, DIR_FLAGS);
  }
}

/** Родительский каталог, удерживаемый открытым дескриптором (Linux). */
async function openParentPinned(root: string, candidate: string, create: boolean): Promise<ParentRef | null> {
  const safeRoot = await realpath(root);
  const { segments, name } = relativeSegments(root, candidate);
  let dir = await open(safeRoot, DIR_FLAGS);
  try {
    for (const segment of segments) {
      const child = await openDirEntry(fdEntryPath(dir, segment), create);
      if (!child) {
        await dir.close();
        return null;
      }
      await dir.close().catch(() => undefined);
      dir = child;
    }
  } catch (error) {
    await dir.close().catch(() => undefined);
    throw error;
  }
  return { dir, dirPath: path.join(safeRoot, ...segments), name };
}

async function openParent(root: string, candidate: string, create: boolean): Promise<ParentRef | null> {
  return PINNED_DIRS ? openParentPinned(root, candidate, create) : openParentByPath(root, candidate, create);
}

/**
 * Открытый файл — это уже не «путь, который можно подменить»: дескриптор смотрит на конкретный
 * inode. На Linux `/proc/self/fd/N` показывает его реальный путь, и проверка закрывает окно
 * между `realpath` и `open`. На других системах такой проверки нет — остаётся O_NOFOLLOW.
 */
async function assertHandleInside(handle: { fd: number }, safeRoot: string) {
  let target: string;
  try {
    target = await realpath("/proc/self/fd/" + handle.fd);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (!inside(safeRoot, target)) throw new Error("Путь выходит за пределы песочницы");
}

export async function assertRegularFile(root: string, candidate: string) {
  const resolved = await resolveInsideSandbox(root, candidate);
  const info = await lstat(resolved);
  if (!info.isFile()) throw new Error("Читать можно только обычные файлы");
  return resolved;
}

/** Байты файла проекта; символическая ссылка не раскрывается. */
export async function readFileBytesInside(root: string, candidate: string) {
  const safeRoot = await realpath(root);
  const target = await resolveInsideSandbox(root, candidate);
  const handle = await open(target, READ_FLAGS);
  try {
    await assertHandleInside(handle, safeRoot);
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Читать можно только обычные файлы");
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/** Текст из файла проекта; символическая ссылка не раскрывается. */
export async function readFileInside(root: string, candidate: string) {
  return (await readFileBytesInside(root, candidate)).toString("utf8");
}

/** Запись файла проекта: родители создаются внутри проверенной цепочки, ссылки отвергаются. */
export async function writeFileInside(root: string, candidate: string, content: string | Uint8Array) {
  const safeRoot = await realpath(root);
  const parent = await openParent(root, candidate, true);
  if (!parent) throw new Error("Не удалось подготовить каталог для файла");
  try {
    const handle = await open(entryPath(parent), WRITE_FLAGS, 0o644);
    try {
      // Сначала убеждаемся, что дескриптор смотрит внутрь песочницы, и только потом
      // очищаем файл: иначе `O_TRUNC` обнулил бы чужой файл до проверки.
      await assertHandleInside(handle, safeRoot);
      const info = await handle.stat();
      if (!info.isFile()) throw new Error("Записывать можно только обычные файлы");
      await handle.truncate(0);
      await handle.writeFile(content);
    } finally {
      await handle.close();
    }
    return path.join(parent.dirPath, parent.name);
  } finally {
    await closeParent(parent);
  }
}

/** Каталог проекта: промежуточные папки создаются внутри проверенной цепочки. */
export async function mkdirInside(root: string, candidate: string) {
  const parent = await openParent(root, candidate, true);
  if (!parent) throw new Error("Не удалось подготовить каталог");
  try {
    const target = entryPath(parent);
    const info = await statOrNull(target);
    if (info) {
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("По этому пути уже есть файл");
      return path.join(parent.dirPath, parent.name);
    }
    try {
      await mkdir(target, { mode: 0o777 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const raced = await statOrNull(target);
      if (!raced || raced.isSymbolicLink() || !raced.isDirectory()) throw error;
    }
    return path.join(parent.dirPath, parent.name);
  } finally {
    await closeParent(parent);
  }
}

async function unlinkIfExists(target: string) {
  try {
    await unlink(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/**
 * Рекурсивное удаление через удержанный дескриптор каталога: каждый шаг идёт по
 * `/proc/self/fd/<fd>/<имя>`, поэтому подмена подкаталога ссылкой не уведёт удаление наружу.
 * Ссылка удаляется как ссылка, её цель не затрагивается.
 */
async function removeTreePinned(dir: FileHandle, name: string) {
  const target = fdEntryPath(dir, name);
  let info;
  try {
    info = await lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (!info.isDirectory()) {
    await unlinkIfExists(target);
    return;
  }
  let child: FileHandle;
  try {
    child = await open(target, DIR_FLAGS);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    // Каталог подменили ссылкой или файлом: удаляем саму запись, не переходя по ней.
    await unlinkIfExists(target);
    return;
  }
  try {
    for (const entry of await readdir(fdEntryPath(child))) {
      await removeTreePinned(child, entry);
    }
  } finally {
    await child.close().catch(() => undefined);
  }
  try {
    await rmdir(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Удаление: сама ссылка удаляется как ссылка, переход по ней не выполняется. */
export async function deleteInside(root: string, candidate: string) {
  const parent = await openParent(root, candidate, false);
  if (!parent) return false;
  try {
    const target = entryPath(parent);
    const info = await statOrNull(target);
    if (!info) return false;
    if (parent.dir) {
      await removeTreePinned(parent.dir, parent.name);
    } else {
      await rm(target, { recursive: true, force: true });
    }
    return true;
  } finally {
    await closeParent(parent);
  }
}

/** Переименование: источник и приёмник проверены по компонентам, ссылки не раскрываются. */
export async function renameInside(root: string, from: string, to: string) {
  const source = await openParent(root, from, false);
  if (!source) throw Object.assign(new Error("Файл или каталог не найден"), { code: "ENOENT" });
  try {
    const target = await openParent(root, to, true);
    if (!target) throw new Error("Не удалось подготовить каталог для переименования");
    try {
      const info = await statOrNull(entryPath(source));
      if (!info) throw Object.assign(new Error("Файл или каталог не найден"), { code: "ENOENT" });
      await rename(entryPath(source), entryPath(target));
    } finally {
      await closeParent(target);
    }
  } finally {
    await closeParent(source);
  }
}

/** Содержимое каталога без символических ссылок: читать их всё равно нельзя. */
export async function listInside(root: string, candidate: string): Promise<Dirent[]> {
  const target = await resolveInsideSandbox(root, candidate);
  const entries = await readdir(target, { withFileTypes: true });
  return entries.filter(entry => !entry.isSymbolicLink());
}
