import { lstat, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { hostPathFor, sandboxRootDir } from "../../sandbox/config.js";
import { openFileForSandbox } from "../../sandbox/permissions.js";
import { ensureRuntimeDir } from "../../sandbox/runtime-dirs.js";
import type { SandboxConfig } from "../../sandbox/sandbox-types.js";
import { CLIENT_DB_CA_CONTAINER_PATH, CLIENT_DB_CA_DEFAULT_FILE } from "./config.js";

/**
 * Публичный CA клиентской базы для контейнера проекта.
 *
 * PgBouncer предъявляет лист ноды, подписанный корневым CA платформы, а клиент проверяет
 * цепочку и IP из SAN (`sslmode=verify-full`). CA лежит на ноде, а проекту нужен файл внутри
 * контейнера — на него указывает `sslrootcert` в `DATABASE_URL`.
 *
 * Файл собирается вне проекта, рядом с временными секретами предпросмотра
 * (`.secret-runtime-ca/<проект>`), а в рабочей области остаётся только пустая точка
 * монтирования — так же, как у `.env.local`. Сам CA не секрет, но в проекте ему нечего делать.
 */
const RUNTIME_DIR = ".secret-runtime-ca";
const PLACEHOLDER = ".webnestdev-db-ca.crt";

export type ClientDatabaseCaMount = {
  mounts: string[];
  cleanup: () => Promise<void>;
};

function runtimeDir(projectId: string) {
  return path.join(sandboxRootDir(), RUNTIME_DIR, projectId.replace(/[^A-Za-z0-9._-]/g, "_"));
}

/** Сколько запусков проекта одновременно держат файл: источник убирает последний. */
const active = new Map<string, number>();

export type ClientDatabaseCaMountOptions = {
  /**
   * Создавать ли пустую точку `.webnestdev-db-ca.crt` в корне проекта. Предпросмотру она нужна,
   * чтобы Docker смонтировал файл поверх неё; serverless-функция получает read-only релиз,
   * и трогать его каталог нельзя.
   */
  placeholder?: boolean;
};

export async function clientDatabaseCaMount(
  config: Pick<SandboxConfig, "projectId"> & { root?: string },
  env: NodeJS.ProcessEnv = process.env,
  options: ClientDatabaseCaMountOptions = {},
): Promise<ClientDatabaseCaMount> {
  const source = (env.CLIENT_DB_CA_FILE ?? "").trim() || CLIENT_DB_CA_DEFAULT_FILE;
  const info = await lstat(source).catch(() => null);
  if (!info || !info.isFile() || info.size === 0) {
    // CA не подготовлен: клиентская база выключена или install.sh ещё не запускался. Строку
    // с `sslrootcert` в этом случае тоже не выдаём (см. CLIENT_DB_SSL и config.ts).
    return { mounts: [], cleanup: async () => undefined };
  }
  const pem = await readFile(source);
  const dir = runtimeDir(config.projectId);
  const runtimeFile = path.join(dir, "ca.crt");
  const placeholderMode = options.placeholder !== false;
  const targetInProject = placeholderMode && config.root ? path.join(config.root, PLACEHOLDER) : null;
  let placeholder = false;
  try {
    // Родительский каталог создаётся здесь же: на ноде без sandbox-ownership.sh его нет, и
    // голый `mkdir` падал с EACCES, называя только каталог проекта.
    await ensureRuntimeDir(dir);
    await writeFile(runtimeFile, pem, { mode: 0o600 });
    await openFileForSandbox(runtimeFile);

    if (targetInProject) {
      const existing = await lstat(targetInProject).catch(() => null);
      if (existing) {
        if (!existing.isFile()) {
          throw new Error(
            "Точка монтирования CA клиентской базы не является обычным файлом: " + PLACEHOLDER,
          );
        }
        // Пустая заготовка прошлого запуска — это наша точка монтирования. Файл с содержимым
        // принадлежит проекту: молча перекрывать его нельзя.
        if (existing.size > 0) {
          throw new Error(
            "В проекте есть " + PLACEHOLDER + " с содержимым — CA не монтируется поверх него",
          );
        }
      } else {
        await writeFile(targetInProject, "", { mode: 0o600 });
        await openFileForSandbox(targetInProject);
        placeholder = true;
      }
    }
  } catch (error) {
    if (placeholder && targetInProject) await rm(targetInProject, { force: true }).catch(() => undefined);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }

  active.set(dir, (active.get(dir) ?? 0) + 1);
  let released = false;
  const cleanup = async () => {
    if (released) return;
    released = true;
    const left = (active.get(dir) ?? 1) - 1;
    if (left > 0) {
      active.set(dir, left);
      return;
    }
    active.delete(dir);
    // Источник bind-mount удаляется после `docker run`: работающий контейнер уже держит
    // монтирование, а следующему запуску файл создаст эта же функция.
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    if (placeholder && targetInProject) await rm(targetInProject, { force: true }).catch(() => undefined);
  };
  return {
    mounts: ["-v", hostPathFor(runtimeFile) + ":" + CLIENT_DB_CA_CONTAINER_PATH + ":ro"],
    cleanup,
  };
}

/** Убирает всё, что осталось после падения сервера: каталог с CA не нужен. */
export async function clearAllClientDatabaseCa() {
  const dir = path.join(sandboxRootDir(), RUNTIME_DIR);
  try {
    await rm(dir, { recursive: true, force: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Каталог мог достаться root:root (Docker создал source раньше). Ошибку не превращаем в
    // отказ старта сервера: владельца исправит таймер `webnestdev-sandbox-ownership`.
    if (code !== "EACCES" && code !== "EPERM" && code !== "EBUSY") throw error;
    console.warn("[client-db] временные CA не удалены (" + code + "): починит таймер владельцев");
  }
}
