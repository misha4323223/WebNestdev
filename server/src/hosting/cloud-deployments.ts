import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { getTable, initializeStorage, isPostgresEnabled, ydbQuery } from "../storage/ydb.js";

/**
 * Привязки облачных функций сайтов (Yandex Cloud Functions).
 *
 * Отдельные таблицы, а не колонки в `sites`/`site_releases`: у обычных сайтов без
 * функций этих полей нет, а миграция не должна переписывать каждый SELECT хранилища
 * сайтов. Ключ привязки релиза — `release_id`; сайт и функция хранятся рядом для уборки.
 * В JSON-режиме (локальная разработка и тесты) — отдельный файл рядом с `state.json`.
 */

export type SiteCloudFunction = {
  siteId: string;
  functionId: string;
  functionName: string;
  updatedAt: string;
};

export type CloudDeploymentStatus = "" | "creating" | "ready" | "failed" | "deleting";

export type ReleaseCloudDeployment = {
  releaseId: string;
  siteId: string;
  functionId: string;
  versionId: string;
  versionTag: string;
  runtime: string;
  memoryMb: number;
  timeoutMs: number;
  packageBucket: string;
  packageObject: string;
  packageSha256: string;
  status: CloudDeploymentStatus;
  error: string;
  updatedAt: string;
};

type SiteFunctionRow = {
  site_id: string;
  function_id: string;
  function_name: string;
  updated_at: string | Date;
};

type DeploymentRow = {
  release_id: string;
  site_id: string;
  function_id: string;
  version_id: string;
  version_tag: string;
  runtime: string;
  memory_mb: number | string;
  timeout_ms: number | string;
  package_bucket: string;
  package_object: string;
  package_sha256: string;
  status: string;
  error: string;
  updated_at: string | Date;
};

function toIso(value: string | Date | null | undefined) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function toNumber(value: number | string | null | undefined) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function siteFunctionFromRow(row: SiteFunctionRow): SiteCloudFunction {
  return {
    siteId: row.site_id,
    functionId: row.function_id ?? "",
    functionName: row.function_name ?? "",
    updatedAt: toIso(row.updated_at),
  };
}

export function deploymentFromRow(row: DeploymentRow): ReleaseCloudDeployment {
  return {
    releaseId: row.release_id,
    siteId: row.site_id,
    functionId: row.function_id ?? "",
    versionId: row.version_id ?? "",
    versionTag: row.version_tag ?? "",
    runtime: row.runtime ?? "",
    memoryMb: toNumber(row.memory_mb),
    timeoutMs: toNumber(row.timeout_ms),
    packageBucket: row.package_bucket ?? "",
    packageObject: row.package_object ?? "",
    packageSha256: row.package_sha256 ?? "",
    status: (row.status as CloudDeploymentStatus) ?? "",
    error: row.error ?? "",
    updatedAt: toIso(row.updated_at),
  };
}

// ─── JSON fallback ────────────────────────────────────────────────────────────

type JsonState = {
  version: 1;
  functions: Record<string, SiteCloudFunction>;
  deployments: Record<string, ReleaseCloudDeployment>;
};

const jsonQueues = new Map<string, Promise<unknown>>();

function jsonFile() {
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), "hosting", "cloud-deployments.json");
}

function withJsonLock<T>(action: () => Promise<T>): Promise<T> {
  const file = jsonFile();
  const previous = jsonQueues.get(file) ?? Promise.resolve();
  const next = previous.then(action, action);
  jsonQueues.set(file, next.then(() => undefined, () => undefined));
  return next;
}

async function readJsonState(): Promise<JsonState> {
  try {
    const parsed = JSON.parse(await readFile(jsonFile(), "utf8")) as Partial<JsonState>;
    if (parsed.version !== 1) throw new Error("Повреждённое хранилище облачных функций");
    return {
      version: 1,
      functions: parsed.functions && typeof parsed.functions === "object" ? parsed.functions : {},
      deployments: parsed.deployments && typeof parsed.deployments === "object" ? parsed.deployments : {},
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, functions: {}, deployments: {} };
    throw error;
  }
}

async function writeJsonState(state: JsonState) {
  const file = jsonFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, JSON.stringify(state), { encoding: "utf8", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────

function sqlTable(name: string) {
  return ydbQuery().identifier(getTable(name));
}

export async function getSiteCloudFunction(siteId: string): Promise<SiteCloudFunction | null> {
  if (!siteId) return null;
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("site_functions");
    const [rows] = await ydbQuery()<SiteFunctionRow[]>`
      SELECT site_id, function_id, function_name, updated_at FROM ${table} WHERE site_id = ${siteId} LIMIT 1`;
    return rows[0] ? siteFunctionFromRow(rows[0]) : null;
  }
  return withJsonLock(async () => (await readJsonState()).functions[siteId] ?? null);
}

export async function setSiteCloudFunction(input: {
  siteId: string;
  functionId: string;
  functionName: string;
}): Promise<SiteCloudFunction> {
  const now = new Date().toISOString();
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("site_functions");
    await ydbQuery()`
      INSERT INTO ${table} (site_id, function_id, function_name, updated_at)
      VALUES (${input.siteId}, ${input.functionId}, ${input.functionName}, ${now})
      ON CONFLICT (site_id) DO UPDATE
        SET function_id = ${input.functionId}, function_name = ${input.functionName}, updated_at = ${now}`;
    return { ...input, updatedAt: now };
  }
  return withJsonLock(async () => {
    const state = await readJsonState();
    const record: SiteCloudFunction = { ...input, updatedAt: now };
    state.functions[input.siteId] = record;
    await writeJsonState(state);
    return record;
  });
}

export async function clearSiteCloudFunction(siteId: string): Promise<void> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("site_functions");
    await ydbQuery()`DELETE FROM ${table} WHERE site_id = ${siteId}`;
    return;
  }
  await withJsonLock(async () => {
    const state = await readJsonState();
    if (!state.functions[siteId]) return;
    delete state.functions[siteId];
    await writeJsonState(state);
  });
}

export async function getReleaseCloudDeployment(releaseId: string): Promise<ReleaseCloudDeployment | null> {
  if (!releaseId) return null;
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("site_release_deployments");
    const [rows] = await ydbQuery()<DeploymentRow[]>`
      SELECT release_id, site_id, function_id, version_id, version_tag, runtime, memory_mb, timeout_ms,
             package_bucket, package_object, package_sha256, status, error, updated_at
        FROM ${table} WHERE release_id = ${releaseId} LIMIT 1`;
    return rows[0] ? deploymentFromRow(rows[0]) : null;
  }
  return withJsonLock(async () => (await readJsonState()).deployments[releaseId] ?? null);
}

export async function setReleaseCloudDeployment(
  input: Omit<ReleaseCloudDeployment, "updatedAt"> & { updatedAt?: string },
): Promise<ReleaseCloudDeployment> {
  const record: ReleaseCloudDeployment = { ...input, updatedAt: input.updatedAt ?? new Date().toISOString() };
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("site_release_deployments");
    await ydbQuery()`
      INSERT INTO ${table}
        (release_id, site_id, function_id, version_id, version_tag, runtime, memory_mb, timeout_ms,
         package_bucket, package_object, package_sha256, status, error, updated_at)
      VALUES (${record.releaseId}, ${record.siteId}, ${record.functionId}, ${record.versionId}, ${record.versionTag},
              ${record.runtime}, ${record.memoryMb}, ${record.timeoutMs}, ${record.packageBucket}, ${record.packageObject},
              ${record.packageSha256}, ${record.status}, ${record.error}, ${record.updatedAt})
      ON CONFLICT (release_id) DO UPDATE
        SET site_id = ${record.siteId}, function_id = ${record.functionId}, version_id = ${record.versionId},
            version_tag = ${record.versionTag}, runtime = ${record.runtime}, memory_mb = ${record.memoryMb},
            timeout_ms = ${record.timeoutMs}, package_bucket = ${record.packageBucket}, package_object = ${record.packageObject},
            package_sha256 = ${record.packageSha256}, status = ${record.status}, error = ${record.error},
            updated_at = ${record.updatedAt}`;
    return record;
  }
  return withJsonLock(async () => {
    const state = await readJsonState();
    state.deployments[record.releaseId] = record;
    await writeJsonState(state);
    return record;
  });
}

export async function clearReleaseCloudDeployment(releaseId: string): Promise<void> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("site_release_deployments");
    await ydbQuery()`DELETE FROM ${table} WHERE release_id = ${releaseId}`;
    return;
  }
  await withJsonLock(async () => {
    const state = await readJsonState();
    if (!state.deployments[releaseId]) return;
    delete state.deployments[releaseId];
    await writeJsonState(state);
  });
}

/** Убирает привязки всех релизов сайта (после удаления облачной функции сайта). */
export async function clearSiteReleaseDeployments(siteId: string): Promise<void> {
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("site_release_deployments");
    await ydbQuery()`DELETE FROM ${table} WHERE site_id = ${siteId}`;
    return;
  }
  await withJsonLock(async () => {
    const state = await readJsonState();
    let changed = false;
    for (const [releaseId, item] of Object.entries(state.deployments)) {
      if (item.siteId !== siteId) continue;
      delete state.deployments[releaseId];
      changed = true;
    }
    if (changed) await writeJsonState(state);
  });
}

/** Незавершённые операции (creating/deleting) для `reconcile`: их доводит до конца уборка. */
export async function listUnsettledReleaseDeployments(limit = 50): Promise<ReleaseCloudDeployment[]> {
  const max = Math.max(1, Math.min(200, Math.floor(limit)));
  if (isPostgresEnabled()) {
    await initializeStorage();
    const table = sqlTable("site_release_deployments");
    const [rows] = await ydbQuery()<DeploymentRow[]>`
      SELECT release_id, site_id, function_id, version_id, version_tag, runtime, memory_mb, timeout_ms,
             package_bucket, package_object, package_sha256, status, error, updated_at
        FROM ${table}
       WHERE status IN ('creating', 'deleting')
       ORDER BY updated_at ASC
       LIMIT ${max}`;
    return rows.map(deploymentFromRow);
  }
  return withJsonLock(async () =>
    Object.values((await readJsonState()).deployments)
      .filter(item => item.status === "creating" || item.status === "deleting")
      .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))
      .slice(0, max));
}
