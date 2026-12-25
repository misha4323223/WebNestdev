import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FunctionReleaseManifest } from "../build.js";
import { createZip, type ZipEntry } from "./zip.js";

/**
 * ZIP-пакет облачной функции сайта.
 *
 * В одном пакете: `index.js` (router, точка входа `index.handler`), `package.json` с
 * `{"type":"module"}`, `manifest.json` релиза и бандлы `functions/<name>/index.mjs` и
 * `jobs/<name>/index.mjs`. Router импортирует модуль только выбранной функции, поэтому
 * холодный старт не выполняет top-level код всех функций сайта.
 *
 * Секретов в пакете нет: значения env проекта передаются в конверте вызова, а не в
 * переменных версии Yandex (там лимит 4 КБ) и не в файлах.
 */

export const CLOUD_RUNTIME = "nodejs22";
export const CLOUD_ENTRYPOINT = "index.handler";
/** Распакованный пакет Yandex принимает до 680 МБ, ZIP — до 128 МБ; держим запас. */
export const CLOUD_PACKAGE_MAX_BYTES = 100 * 1024 * 1024;
/** Yandex принимает ZIP прямо в запросе версии до 3,5 МБ; base64 добавляет 33%, поэтому держим 2,5 МиБ. */
export const CLOUD_PACKAGE_INLINE_MAX_BYTES = 2.5 * 1024 * 1024;

const NAME = /^[a-z][a-z0-9-]{0,62}$/;
const ROUTER_FILE = fileURLToPath(new URL("./adapter/router.mjs", import.meta.url));

export class CloudPackageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CloudPackageError";
  }
}

function sha256Hex(value: Buffer | string) {
  return createHash("sha256").update(value).digest("hex");
}

/** Полный ключ объекта в бакете: `<platformPrefix>/<functionsPrefix>/<siteId>/<releaseId>.zip`. */
export function cloudPackageObjectKey(prefix: string, siteId: string, releaseId: string) {
  const clean = prefix.replace(/^\/+|\/+$/g, "");
  return [clean, siteId, releaseId + ".zip"].filter(Boolean).join("/");
}

export async function createCloudPackage(input: {
  functionsDir: string;
  manifest: FunctionReleaseManifest;
}): Promise<{ zip: Buffer; sha256: string; files: string[]; unpackedBytes: number }> {
  const entries: ZipEntry[] = [];
  const files: string[] = [];
  let unpackedBytes = 0;

  async function add(name: string, data: Buffer) {
    unpackedBytes += data.byteLength;
    if (unpackedBytes > CLOUD_PACKAGE_MAX_BYTES) {
      throw new CloudPackageError("Пакет функций больше " + Math.round(CLOUD_PACKAGE_MAX_BYTES / 1024 / 1024) + " МиБ");
    }
    entries.push({ name, data });
    files.push(name);
  }

  const router = await readFile(ROUTER_FILE).catch(() => null);
  if (!router) throw new CloudPackageError("Не найден router облачной функции (adapter/router.mjs)");
  await add("index.js", router);
  await add("package.json", Buffer.from(JSON.stringify({ name: "webnestdev-site-functions", private: true, type: "module" }), "utf8"));
  await add("manifest.json", Buffer.from(JSON.stringify(input.manifest), "utf8"));

  const bundles: Array<{ dir: "functions" | "jobs"; name: string }> = [
    ...input.manifest.functions.map(entry => ({ dir: "functions" as const, name: entry.name })),
    ...(input.manifest.jobs ?? []).map(entry => ({ dir: "jobs" as const, name: entry.name })),
  ];
  if (!bundles.length) throw new CloudPackageError("В релизе нет функций для облачного пакета");

  for (const bundle of bundles) {
    if (!NAME.test(bundle.name)) throw new CloudPackageError("Некорректное имя функции в манифесте: " + bundle.name);
    const file = path.join(input.functionsDir, bundle.name, "index.mjs");
    const data = await readFile(file).catch(() => null);
    if (!data || !data.byteLength) {
      throw new CloudPackageError("Не найден собранный бандл " + bundle.dir + "/" + bundle.name + "/index.mjs");
    }
    await add(bundle.dir + "/" + bundle.name + "/index.mjs", data);
  }

  const zip = createZip(entries);
  if (zip.byteLength > CLOUD_PACKAGE_MAX_BYTES) {
    throw new CloudPackageError("ZIP-пакет функций больше " + Math.round(CLOUD_PACKAGE_MAX_BYTES / 1024 / 1024) + " МиБ");
  }
  return { zip, sha256: sha256Hex(zip), files, unpackedBytes };
}
