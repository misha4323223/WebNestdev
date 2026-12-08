import { readFile } from "node:fs/promises";
import path from "node:path";
import { writeFileInside } from "../sandbox/path-guard.js";
import { openDirsForSandbox, openFileForSandbox } from "../sandbox/permissions.js";

/**
 * Последние мобильные сборки проекта.
 *
 * `expo.build` отвечает идентификатором и ссылкой сразу, но разговор может быть новым, а сборка —
 * прошлой: без записи агент не знает, что запускалось, и `expo.build_status` без аргумента
 * остаётся единственной догадкой. Хранилище намеренно маленькое — файл рядом с остальными
 * служебными данными проекта (`.webnestdev/`, вне git), а не таблица в базе: это подсказка для
 * модели, а не учётная запись, и потеря файла ничего не ломает.
 */

const STORE_FILE = ".webnestdev/expo-builds.json";
const MAX_BUILDS = 5;

export type StoredBuild = {
  id: string;
  url: string | null;
  platform: string | null;
  profile: string | null;
  status: string | null;
  /** Каталог приложения внутри проекта; `""` — корень. */
  appCwd: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string | null;
};

type Store = { version: 1; builds: StoredBuild[] };

function clean(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 300) : "";
}

/** Разбор файла: битый или чужой формат — это пустой список, а не ошибка инструмента. */
export function parseBuildStore(raw: string): StoredBuild[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const builds = (parsed as Store | null)?.builds;
  if (!Array.isArray(builds)) return [];
  const result: StoredBuild[] = [];
  for (const item of builds) {
    const id = clean((item as StoredBuild | null)?.id);
    if (!id) continue;
    result.push({
      id,
      url: clean((item as StoredBuild).url) || null,
      platform: clean((item as StoredBuild).platform) || null,
      profile: clean((item as StoredBuild).profile) || null,
      status: clean((item as StoredBuild).status) || null,
      appCwd: clean((item as StoredBuild).appCwd),
      startedAt: clean((item as StoredBuild).startedAt),
      updatedAt: clean((item as StoredBuild).updatedAt) || clean((item as StoredBuild).startedAt),
      ...(clean((item as StoredBuild).completedAt) ? { completedAt: clean((item as StoredBuild).completedAt) } : {}),
    });
    if (result.length >= MAX_BUILDS) break;
  }
  return result;
}

/** Чтение; отсутствие файла или прав — пустой список, потому что это только подсказка. */
export async function readBuildStore(root: string): Promise<StoredBuild[]> {
  try {
    return parseBuildStore(await readFile(path.join(root, STORE_FILE), "utf8"));
  } catch {
    return [];
  }
}

async function writeBuildStore(root: string, builds: StoredBuild[]) {
  const target = path.join(root, STORE_FILE);
  const store: Store = { version: 1, builds: builds.slice(0, MAX_BUILDS) };
  await writeFileInside(root, target, JSON.stringify(store, null, 2) + "\n");
  await openDirsForSandbox(root, path.dirname(target));
  await openFileForSandbox(target);
}

function sameBuild(build: StoredBuild, id: string) {
  return build.id === id;
}

/** Запомнить запущенную сборку: новая запись вытесняет самую старую. */
export async function rememberBuild(root: string, build: Omit<StoredBuild, "startedAt" | "updatedAt"> & { startedAt?: string }) {
  const now = new Date().toISOString();
  const builds = (await readBuildStore(root)).filter(item => !sameBuild(item, build.id));
  builds.unshift({
    ...build,
    startedAt: build.startedAt || now,
    updatedAt: now,
    ...(build.completedAt ? { completedAt: build.completedAt } : {}),
  });
  await writeBuildStore(root, builds);
}

/** Обновить статус уже известной сборки; незнакомый id просто игнорируется. */
export async function updateStoredBuild(
  root: string,
  id: string,
  patch: { status?: string | null; completedAt?: string | null; url?: string | null },
) {
  const builds = await readBuildStore(root);
  const index = builds.findIndex(item => sameBuild(item, id));
  if (index < 0) return false;
  const current = builds[index]!;
  builds[index] = {
    ...current,
    ...(patch.status !== undefined ? { status: patch.status || null } : {}),
    ...(patch.url ? { url: patch.url } : {}),
    ...(patch.completedAt ? { completedAt: patch.completedAt } : {}),
    updatedAt: new Date().toISOString(),
  };
  await writeBuildStore(root, builds);
  return true;
}

/** Сборки одного приложения, свежие сверху: у проекта может быть несколько Expo-каталогов. */
export function buildsForApp(builds: readonly StoredBuild[], appCwd: string) {
  const target = appCwd.trim().replace(/^\.\//, "");
  return builds.filter(build => build.appCwd === target);
}
