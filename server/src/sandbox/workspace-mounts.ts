import { chmod, chown, lstat, mkdir } from "node:fs/promises";
import path from "node:path";
import { SANDBOX_GID, SANDBOX_UID } from "./permissions.js";

/**
 * Точки монтирования внутри рабочей папки проекта.
 *
 * Кэш зависимостей монтируется поверх `/workspace/node_modules`, а каталога `node_modules` в
 * проекте до `docker run` не создаёт никто. Docker — демон от root — создаёт отсутствующий mount
 * target сам и оставляет его `root:root`, после чего `npm install` внутри контейнера (uid 1000)
 * получает `EPERM chmod …/node_modules`: API видит чужие права и 21 раз за прогон пытается их
 * поправить. Тот же механизм уже обойдён для `.env.local` и для CA, но не для `node_modules`.
 *
 * Здесь точка монтирования создаётся до Docker и сразу с нужным владельцем — идемпотентно:
 * существующий каталог только проверяется (один `lstat`), а `chown`/`chmod` выполняются, лишь
 * когда права действительно не те. Ошибку не глушим: вызывающий пишет `warn` и продолжает, потому
 * что без точки монтирования Docker справится сам — просто от root, как раньше.
 */

export type MountTargetDeps = {
  /** `lstat` с `null` вместо ошибки: так отсутствие каталога — обычный случай, а не исключение. */
  stat?: (target: string) => Promise<{ isDirectory(): boolean; uid: number; gid: number; mode: number } | null>;
  mkdir?: (target: string, mode: number) => Promise<void>;
  chown?: (target: string, uid: number, gid: number) => Promise<void>;
  chmod?: (target: string, mode: number) => Promise<void>;
};

/** Имя внутри проекта — один сегмент: `node_modules`, но не `../.ssh` и не `a/b`. */
function assertMountName(name: string) {
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name === "." || name === "..") {
    throw new Error("недопустимое имя точки монтирования в проекте: " + name);
  }
}

/**
 * Создаёт `<root>/<name>` до запуска контейнера и делает его каталогом uid:gid 1000:1000 с
 * правами 775. Возвращает путь точки монтирования.
 */
export async function ensureWorkspaceMountTarget(
  root: string,
  name: string,
  deps: MountTargetDeps = {},
): Promise<string> {
  assertMountName(name);
  const target = path.join(root, name);
  const stat = deps.stat ?? ((dir: string) => lstat(dir).catch(() => null));
  const makeDir = deps.mkdir ?? ((dir: string, mode: number) => mkdir(dir, { recursive: true, mode }));
  const own = deps.chown ?? ((dir: string, uid: number, gid: number) => chown(dir, uid, gid));
  const mode = deps.chmod ?? ((dir: string, value: number) => chmod(dir, value));

  let info = await stat(target);
  if (!info) {
    await makeDir(target, 0o775);
    info = await stat(target);
  }
  if (!info?.isDirectory()) {
    throw new Error("точка монтирования " + target + " существует, но это не каталог");
  }
  // Смена владельца — не повод падать: сервер может быть запущен не от root (локальная
  // разработка), и тогда прав менять нельзя. Каталог всё равно уже создан — Docker больше не
  // порождает его от себя, а `openProjectForSandbox` добирает остальное.
  if (info.uid !== SANDBOX_UID || info.gid !== SANDBOX_GID) {
    await own(target, SANDBOX_UID, SANDBOX_GID).catch(() => undefined);
  }
  // umask снимает бит группы у `mkdir(0o775)`, поэтому права выставляются явно.
  if ((info.mode & 0o777) !== 0o775) {
    await mode(target, 0o775).catch(() => undefined);
  }
  return target;
}

/** Несколько точек сразу: сейчас это только `node_modules`, но список остаётся явным. */
export async function ensureWorkspaceMountTargets(root: string, names: readonly string[]): Promise<void> {
  for (const name of names) await ensureWorkspaceMountTarget(root, name);
}
