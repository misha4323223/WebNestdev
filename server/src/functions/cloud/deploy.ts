import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { objectStoreConfigFromEnv, s3ObjectStore, type ObjectStore } from "../../storage/object-store.js";
import {
  clearReleaseCloudDeployment,
  clearSiteCloudFunction,
  clearSiteReleaseDeployments,
  getReleaseCloudDeployment,
  getSiteCloudFunction,
  listUnsettledReleaseDeployments,
  setReleaseCloudDeployment,
  setSiteCloudFunction,
  type ReleaseCloudDeployment,
} from "../../hosting/cloud-deployments.js";
import type { FunctionReleaseManifest } from "../build.js";
import { CloudApiError, createCloudFunctionsClient, type CloudFunctionResource, type CloudFunctionsClient } from "./api.js";
import { cloudFunctionsConfig, type CloudFunctionsConfig } from "./config.js";
import { getCloudFunctionsIamToken, resetCloudIamTokenCache } from "./iam.js";
import {
  CLOUD_ENTRYPOINT,
  CLOUD_PACKAGE_INLINE_MAX_BYTES,
  CLOUD_RUNTIME,
  cloudPackageObjectKey,
  createCloudPackage,
} from "./package.js";

/**
 * Публикация и уборка облачных функций сайта в Yandex Cloud Functions.
 *
 * На релиз создаётся версия функции с тегом `r-<releaseId>`; дверь вызывает функцию по
 * точному тегу, поэтому новый релиз не влияет на работающий старый, а откат сразу
 * возвращает старую версию. Ошибка создания версии оставляет активным старый тег:
 * новая версия/тег/объект S3 убираются одной попыткой, релиз получает ошибку.
 * Ошибка уборки не отменяет публикацию: запись остаётся в статусе `deleting`, и её
 * доводит `reconcileCloudDeployments`.
 */

export type CloudDeployTarget = { siteId: string; slug: string };

export type CloudDeployDeps = {
  config: CloudFunctionsConfig;
  client: CloudFunctionsClient;
  objects: Pick<ObjectStore, "putFile" | "remove" | "head">;
  bucket: string;
  objectKeyPrefix: string;
  /** Порог inline-пакета; по умолчанию CLOUD_PACKAGE_INLINE_MAX_BYTES, 0 — всегда через бакет. */
  inlineMaxBytes?: number;
};

export function cloudReleaseTag(releaseId: string) {
  return "r-" + releaseId.toLowerCase();
}

/** Память версии Yandex: 128 МиБ шагами, не меньше 128 МиБ и не больше 1 ГиБ. */
export function cloudMemoryMb(memoryMb: number) {
  return Math.min(1024, Math.max(128, Math.ceil((memoryMb || 128) / 128) * 128));
}

/** Таймаут версии: максимум по функциям и заданиям релиза плюс 5 секунд запаса. */
export function cloudExecutionTimeout(manifest: FunctionReleaseManifest) {
  const timeouts = [
    ...(manifest.functions ?? []).map(entry => entry.timeoutMs || 10_000),
    ...(manifest.jobs ?? []).map(entry => entry.timeoutMs || 30_000),
  ];
  const maxMs = Math.max(1000, ...timeouts);
  const seconds = Math.min(3600, Math.max(5, Math.ceil((maxMs + 5000) / 1000)));
  return { seconds, text: seconds + "s", timeoutMs: seconds * 1000 };
}

function defaultDeps(): CloudDeployDeps {
  const config = cloudFunctionsConfig();
  if (!config.enabled) throw new Error("Облачные функции выключены (YANDEX_FUNCTIONS_ENABLED=0)");
  if (!config.folderId) throw new Error("Не задан каталог для облачных функций (YANDEX_FUNCTIONS_FOLDER_ID или YANDEX_FOLDER_ID)");
  const store = objectStoreConfigFromEnv();
  if (!store) throw new Error("Для пакетов облачных функций не настроен бакет (PLATFORM_S3_*)");
  if (config.bucket && config.bucket !== store.bucket) {
    throw new Error("YANDEX_FUNCTIONS_BUCKET (" + config.bucket + ") должен совпадать с PLATFORM_S3_BUCKET (" + store.bucket + ")");
  }
  const client = createCloudFunctionsClient({
    token: () => getCloudFunctionsIamToken(config),
    refreshToken: () => {
      resetCloudIamTokenCache();
      return getCloudFunctionsIamToken(config, { force: true });
    },
  });
  return {
    config,
    client,
    objects: s3ObjectStore(store),
    bucket: store.bucket,
    objectKeyPrefix: [store.prefix.replace(/^\/+|\/+$/g, ""), config.prefix].filter(Boolean).join("/"),
  };
}

function resolveDeps(overrides: Partial<CloudDeployDeps>): CloudDeployDeps {
  if (overrides.config && overrides.client && overrides.objects && overrides.bucket !== undefined && overrides.objectKeyPrefix) {
    return overrides as CloudDeployDeps;
  }
  const base = defaultDeps();
  return { ...base, ...overrides };
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function ensureFunction(deps: CloudDeployDeps, siteId: string): Promise<string> {
  const record = await getSiteCloudFunction(siteId);
  const name = "wnd-site-" + siteId;
  let listed: CloudFunctionResource[] | null = null;
  if (record?.functionId) {
    // Запись могла остаться от прежнего каталога: функция из неё в текущем каталоге
    // не видна, и версия ушла бы в чужое облако. При сбое списка доверяем записи.
    listed = await deps.client.listFunctions(deps.config.folderId).catch(() => null);
    if (!listed || listed.some(item => item.id === record.functionId)) return record.functionId;
  }
  let functionId = "";
  const existing = (listed ?? await deps.client.listFunctions(deps.config.folderId).catch(() => [])).find(item => item.name === name);
  if (existing?.id) {
    functionId = existing.id;
  } else {
    try {
      const created = await deps.client.createFunction({
        folderId: deps.config.folderId,
        name,
        labels: { app: "webnestdev", site_id: siteId },
      });
      functionId = created.id;
    } catch (error) {
      // Гонка двух нод: функция уже создана соседом — перечитываем список.
      if (!(error instanceof CloudApiError && error.status === 409)) throw error;
      const raced = (await deps.client.listFunctions(deps.config.folderId)).find(item => item.name === name);
      if (!raced?.id) throw error;
      functionId = raced.id;
    }
  }
  await setSiteCloudFunction({ siteId, functionId, functionName: name });
  return functionId;
}

async function removeVersion(deps: CloudDeployDeps, functionId: string, versionId: string, tag: string) {
  if (!versionId) return;
  try {
    await deps.client.removeTag(versionId, tag);
  } catch (error) {
    if (!(error instanceof CloudApiError && error.status === 404)) throw error;
  }
  await deps.client.deleteVersion(versionId);
}

export async function deploySiteRelease(
  input: { site: CloudDeployTarget; releaseId: string; manifest: FunctionReleaseManifest; functionsDir: string },
  overrides: Partial<CloudDeployDeps> = {},
): Promise<ReleaseCloudDeployment> {
  const deps = resolveDeps(overrides);
  const tag = cloudReleaseTag(input.releaseId);
  if (!/^r-[a-z0-9][a-z0-9-]{0,61}$/.test(tag)) {
    throw new Error("Некорректный идентификатор релиза для тега облачной функции");
  }
  const memoryMb = cloudMemoryMb(Math.max(...input.manifest.functions.map(entry => entry.memoryMb || 128), 0));
  const timeout = cloudExecutionTimeout(input.manifest);
  const pkg = await createCloudPackage({ functionsDir: input.functionsDir, manifest: input.manifest });
  const inlineMaxBytes = deps.inlineMaxBytes ?? CLOUD_PACKAGE_INLINE_MAX_BYTES;
  const inline = pkg.zip.byteLength <= inlineMaxBytes;
  const objectKey = inline ? "" : cloudPackageObjectKey(deps.objectKeyPrefix, input.site.siteId, input.releaseId);
  const functionId = await ensureFunction(deps, input.site.siteId);

  if (!inline) {
    // Пакет загружается до создания версии: версия из S3 читает уже готовый объект.
    const work = await mkdtemp(path.join(tmpdir(), "wnd-fn-package-"));
    try {
      const zipFile = path.join(work, "package.zip");
      await writeFile(zipFile, pkg.zip, { mode: 0o600 });
      await deps.objects.putFile(objectKey, zipFile, "application/zip");
    } catch (error) {
      throw new Error("Не удалось загрузить пакет функций в бакет: " + errorText(error));
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
    const head = await deps.objects.head(objectKey).catch(() => null);
    if (head && head.size !== pkg.zip.byteLength) {
      await deps.objects.remove(objectKey).catch(() => undefined);
      throw new Error("Бакет принял пакет функций не целиком: " + head.size + " из " + pkg.zip.byteLength + " байт");
    }
  }

  const base: Omit<ReleaseCloudDeployment, "updatedAt"> = {
    releaseId: input.releaseId,
    siteId: input.site.siteId,
    functionId,
    versionId: "",
    versionTag: tag,
    runtime: CLOUD_RUNTIME,
    memoryMb,
    timeoutMs: timeout.timeoutMs,
    packageBucket: inline ? "" : deps.bucket,
    packageObject: objectKey,
    packageSha256: pkg.sha256,
    status: "creating",
    error: "",
  };
  await setReleaseCloudDeployment(base);
  let versionId = "";
  try {
    const version = await deps.client.createVersion({
      functionId,
      runtime: CLOUD_RUNTIME,
      entrypoint: CLOUD_ENTRYPOINT,
      memoryBytes: memoryMb * 1024 * 1024,
      executionTimeout: timeout.text,
      ...(inline
        ? { content: pkg.zip.toString("base64") }
        : { package: { bucketName: deps.bucket, objectName: objectKey, sha256: pkg.sha256 } }),
      description: "release " + input.releaseId,
    });
    versionId = version.id;
    await setReleaseCloudDeployment({ ...base, versionId });
    await deps.client.setTag(versionId, tag);
    return await setReleaseCloudDeployment({ ...base, versionId, status: "ready" });
  } catch (error) {
    await removeVersion(deps, functionId, versionId, tag).catch(() => undefined);
    if (objectKey) await deps.objects.remove(objectKey).catch(() => undefined);
    const message = errorText(error);
    await setReleaseCloudDeployment({ ...base, versionId, status: "failed", error: message.slice(0, 1000) }).catch(() => undefined);
    throw new Error("Не удалось развернуть функцию в Yandex Cloud Functions: " + message);
  }
}

/** Убирает версию, тег и пакет релиза. Повторный вызов безопасен (404 — уже удалено). */
export async function removeReleaseDeployment(
  releaseId: string,
  overrides: Partial<CloudDeployDeps> = {},
): Promise<{ removed: boolean }> {
  const existing = await getReleaseCloudDeployment(releaseId);
  if (!existing) return { removed: false };
  if (!existing.functionId && !existing.packageObject) {
    await clearReleaseCloudDeployment(releaseId);
    return { removed: true };
  }
  const deps = resolveDeps(overrides);
  await setReleaseCloudDeployment({ ...existing, status: "deleting", error: "" });
  try {
    if (existing.functionId) await removeVersion(deps, existing.functionId, existing.versionId, existing.versionTag);
    if (existing.packageObject) await deps.objects.remove(existing.packageObject);
    await clearReleaseCloudDeployment(releaseId);
    return { removed: true };
  } catch (error) {
    await setReleaseCloudDeployment({ ...existing, status: "deleting", error: errorText(error).slice(0, 1000) }).catch(() => undefined);
    throw error;
  }
}

/** Удаляет облачную функцию сайта целиком (при удалении сайта/проекта). */
export async function removeSiteCloudFunction(
  siteId: string,
  overrides: Partial<CloudDeployDeps> = {},
): Promise<boolean> {
  const record = await getSiteCloudFunction(siteId);
  if (!record) return false;
  if (record.functionId) {
    const deps = resolveDeps(overrides);
    try {
      await deps.client.deleteFunction(record.functionId);
    } catch (error) {
      if (!(error instanceof CloudApiError && error.status === 404)) throw error;
    }
  }
  await clearSiteCloudFunction(siteId);
  await clearSiteReleaseDeployments(siteId);
  return true;
}

/**
 * Доводит незавершённые облачные развёртывания (creating/deleting старше 10 минут):
 * версия и объект такого релиза не нужны — активным он не стал или уже удаляется.
 */
export async function reconcileCloudDeployments(
  overrides: Partial<CloudDeployDeps> = {},
): Promise<{ checked: number; cleaned: number; errors: number }> {
  if (!overrides.client && !cloudFunctionsConfig().enabled) return { checked: 0, cleaned: 0, errors: 0 };
  const pending = await listUnsettledReleaseDeployments(50);
  const cutoff = Date.now() - 10 * 60 * 1000;
  let cleaned = 0;
  let errors = 0;
  for (const item of pending) {
    const updatedAt = Date.parse(item.updatedAt);
    if (Number.isFinite(updatedAt) && updatedAt > cutoff) continue;
    try {
      await removeReleaseDeployment(item.releaseId, overrides);
      cleaned++;
    } catch {
      errors++;
    }
  }
  return { checked: pending.length, cleaned, errors };
}
