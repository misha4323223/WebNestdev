import { constants } from "node:fs";
import { access } from "node:fs/promises";
import path from "node:path";
import { sandboxRootDir } from "./config.js";

/**
 * Может ли процесс API писать в свои временные каталоги.
 *
 * `.secret-runtime` (env-файлы предпросмотра) и `.secret-runtime-ca` (публичный CA клиентской
 * базы) создаёт сам API рядом с рабочими каталогами. Когда их владелец остаётся `root:root` от
 * внешнего процесса, `mkdir` внутри падает `EACCES`, и три прогона предпросмотра умирают до
 * первого байта кода — при том, что таймер `webnestdev-sandbox-ownership` числится активным.
 *
 * Проверять хеш установленного скрипта из контейнера API нельзя: `/usr/local/sbin` хоста в него
 * не смонтирован. Зато можно проверить то, что действительно важно, — право записи. Каталога
 * может ещё не быть (он создаётся при первом предпросмотре): тогда решает запись в родителя.
 */

export const RUNTIME_DIR_NAMES = [".secret-runtime", ".secret-runtime-ca"] as const;

export type RuntimeDirHealth = { path: string; exists: boolean; writable: boolean };
export type RuntimeDirsHealth = {
  ok: boolean;
  root: string;
  /** API сможет создать отсутствующие каталоги в корне песочниц. */
  rootWritable: boolean;
  dirs: RuntimeDirHealth[];
};

async function canWrite(target: string) {
  try {
    await access(target, constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function runtimeDirsHealth(root: string = sandboxRootDir()): Promise<RuntimeDirsHealth> {
  const rootWritable = await canWrite(root);
  const dirs: RuntimeDirHealth[] = [];
  for (const name of RUNTIME_DIR_NAMES) {
    const dir = path.join(root, name);
    const exists = await canWrite(dir);
    // Отсутствующий каталог создаст сам API, если корень ему доступен на запись.
    dirs.push({ path: dir, exists, writable: exists || rootWritable });
  }
  return { ok: dirs.every(dir => dir.writable), root, rootWritable, dirs };
}
