import { readdir } from "node:fs/promises";
import path from "node:path";
import { isRunActiveAnywhere } from "../agent/run-activity.js";
import { countUserSessions, deleteAccountCredentials, getUser } from "../auth/auth-store.js";
import { countDomainGroups } from "../hosting/domain-store.js";
import { listReleases, listSites } from "../hosting/site-store.js";
import { hostingBytesForUser } from "../hosting/usage.js";
import { enqueueJob } from "../jobs/store.js";
import { listPreviewsAcrossReplicas } from "../preview/preview-store.js";
import { deleteProject, listProjects } from "../project-store.js";
import { sandboxRootPath } from "../sandbox/config.js";
import { listSandboxJobs } from "../sandbox/jobs.js";
import { recordAudit } from "../security/audit-journal.js";
import { PLATFORM_OWNER_ID, platformOwnerEmail } from "./platform-owner.js";
import { deleteUserProfile } from "./profile-store.js";
import { transferProjects } from "./project-transfer.js";
import { readProjectSizes } from "./storage-quota.js";

/**
 * Удаление аккаунта из админки: сначала считается то, что будет затронуто, потом удаляется.
 *
 * Два режима отвечают на два разных вопроса. `account` убирает только вход: человек больше не
 * войдёт, а проекты, сайты и файлы остаются у платформы — их можно вернуть или передать.
 * `account_and_data` убирает и данные: проекты с диалогами и секретами, сайты с релизами, файлы
 * песочниц. Платежи не удаляются: они нужны для учёта и отчётности.
 *
 * Активная работа блокирует удаление, а не «пробуем всё равно»: удалять проект под работающим
 * агентом — значит оставить половину файлов и записей расхода за несуществующим владельцем.
 */

export type DeletionMode = "account" | "account_and_data";

export type DeletionBlocker = { code: string; message: string };

export type DeletionCounts = {
  projects: number;
  sites: number;
  releases: number;
  domains: number;
  sessions: number;
  files: number;
  storageBytes: number;
};

export type DeletionPreview = {
  user: { id: string; email: string; createdAt: string | null };
  counts: DeletionCounts;
  active: { runs: number; previews: number };
  blockers: DeletionBlocker[];
  canDelete: boolean;
};

export type UserDeletionActor = { id: string; email: string };

export type UserDeletionInput = {
  userId: string;
  mode: DeletionMode;
  reason?: string | null;
  transferProjectsToUserId?: string | null;
  actor: UserDeletionActor;
  ip?: string;
};

export type UserDeletionResult = {
  ok: true;
  mode: DeletionMode;
  deleted: { projects: number; sites: number; files: number; sessions: number; storageBytes: number };
  jobId: string | null;
  queued: boolean;
  message: string;
};

export class UserDeletionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number,
    readonly blockers: DeletionBlocker[] = [],
  ) {
    super(message);
    this.name = "UserDeletionError";
  }
}

/** Потолок обхода: счётчик в предпросмотре не должен превращаться в минутное сканирование. */
const PROJECT_FILE_CAP = 50_000;
/** Каталоги, которые не считаются «файлами проекта»: их содержимое восстановимо. */
const SKIPPED_DIRS = new Set(["node_modules", ".git", ".cache", "dist", "build", ".next", ".turbo"]);

async function countFilesIn(dir: string, budget: { left: number }): Promise<number> {
  if (budget.left <= 0) return 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    if (budget.left <= 0) break;
    if (entry.isDirectory()) {
      if (SKIPPED_DIRS.has(entry.name)) continue;
      total += await countFilesIn(path.join(dir, entry.name), budget);
      continue;
    }
    if (!entry.isFile()) continue;
    budget.left -= 1;
    total += 1;
  }
  return total;
}

/** Файлы одного проекта: ограниченный обход без восстановимых каталогов. */
export async function countProjectFiles(projectId: string): Promise<number> {
  return countFilesIn(sandboxRootPath(projectId), { left: PROJECT_FILE_CAP });
}

/** Сколько входов будет закрыто удалением: админке важно видеть это до подтверждения. */
async function countSessions(userId: string): Promise<number> {
  return countUserSessions(userId);
}

export async function deletionPreview(userId: string): Promise<DeletionPreview> {
  const user = await getUser(userId);
  if (!user) throw new UserDeletionError("USER_NOT_FOUND", "Пользователь не найден", 404);

  const [projects, siteList, sizes, hostingBytes, sessions] = await Promise.all([
    listProjects(userId),
    listSites({ userId, limit: 5_000 }),
    readProjectSizes(userId),
    hostingBytesForUser(userId).catch(() => 0),
    countSessions(userId),
  ]);
  let releases = 0;
  let domains = 0;
  let releaseFiles = 0;
  for (const site of siteList) {
    const siteReleases = await listReleases(site.id, 1_000).catch(() => []);
    releases += siteReleases.length;
    for (const release of siteReleases) releaseFiles += release.files;
    domains += await countDomainGroups(site.id).catch(() => 0);
  }

  let projectFiles = 0;
  for (const project of projects) projectFiles += await countProjectFiles(project.id);

  let storageBytes = hostingBytes;
  for (const size of sizes.values()) storageBytes += size.sizeBytes;

  const projectIds = new Set(projects.map(project => project.id));
  let runs = 0;
  for (const project of projects) {
    if (await isRunActiveAnywhere(project.id).catch(() => false)) runs += 1;
  }
  const shared = await listPreviewsAcrossReplicas().catch(() => []);
  const previews = shared.filter(preview => projectIds.has(preview.projectId)).length;
  const jobs = projects.reduce((sum, project) => sum + listSandboxJobs(project.id).length, 0);

  const blockers: DeletionBlocker[] = [];
  if (runs) {
    blockers.push({
      code: "ACTIVE_RUNS",
      message: runs === 1 ? "1 прогон агента идёт" : runs + " прогонов агента идут",
    });
  }
  if (previews) {
    blockers.push({
      code: "ACTIVE_PREVIEWS",
      message: previews === 1 ? "1 предпросмотр запущен" : previews + " предпросмотров запущены",
    });
  }
  if (jobs) {
    blockers.push({
      code: "ACTIVE_JOBS",
      message: jobs === 1 ? "1 команда в песочнице выполняется" : jobs + " команд в песочнице выполняются",
    });
  }

  return {
    user: { id: user.id, email: user.email, createdAt: user.createdAt ?? null },
    counts: {
      projects: projects.length,
      sites: siteList.length,
      releases,
      domains,
      sessions,
      files: releaseFiles + projectFiles,
      storageBytes,
    },
    active: { runs, previews },
    blockers,
    canDelete: blockers.length === 0,
  };
}

/**
 * Удаление аккаунта. Сначала проверяются блокеры и получатель проектов, потом меняются данные:
 * отказ на середине оставил бы аккаунт без входа, но с проектами у прежнего владельца.
 */
export async function deleteUserAccount(input: UserDeletionInput): Promise<UserDeletionResult> {
  const preview = await deletionPreview(input.userId);
  if (preview.blockers.length) {
    throw new UserDeletionError(
      "USER_BUSY",
      "У аккаунта есть активная работа: " + preview.blockers.map(blocker => blocker.message).join(", "),
      409,
      preview.blockers,
    );
  }

  const owner = (input.transferProjectsToUserId ?? "").trim() || PLATFORM_OWNER_ID;
  if (owner === input.userId) {
    throw new UserDeletionError("SAME_USER", "Нельзя передать проекты удаляемому аккаунту", 400);
  }
  if (owner !== PLATFORM_OWNER_ID) {
    const recipient = await getUser(owner).catch(() => null);
    if (!recipient) {
      throw new UserDeletionError("TRANSFER_TARGET_NOT_FOUND", "Аккаунт-получатель проектов не найден", 404);
    }
  }

  const deleted = {
    projects: 0,
    sites: 0,
    files: 0,
    sessions: preview.counts.sessions,
    storageBytes: 0,
  };
  let jobId: string | null = null;
  let queued = false;

  if (input.mode === "account") {
    // Владелец меняется у проектов, сайтов, релизов, доменов, размеров и архивов — одной
    // операцией, которая уже умеет это делать. Файлы и диалоги остаются на месте.
    if (preview.counts.projects) {
      await transferProjects({ fromUserId: input.userId, toUserId: owner });
    }
  } else {
    const projects = await listProjects(input.userId);
    for (const project of projects) {
      await deleteProject(project.id, input.userId);
    }
    deleted.projects = preview.counts.projects;
    deleted.sites = preview.counts.sites;
    deleted.files = preview.counts.files;
    deleted.storageBytes = preview.counts.storageBytes;
    // Холодные архивы и медиа живут вне каталога проекта: их убирает фоновая задача, чтобы
    // админка не ждала бакет. Проекты к этому моменту уже удалены, поэтому список идёт в теле.
    if (projects.length) {
      const job = await enqueueJob({
        kind: "account.delete",
        projectId: "",
        userId: input.userId,
        subject: "account:" + input.userId,
        payloadJson: JSON.stringify({ projectIds: projects.map(project => project.id) }),
        priority: 1,
      });
      jobId = job.id;
      queued = true;
    }
  }

  // Профиль — данные человека, а не проекта: удаляется в обоих режимах. Вход и сессии тоже.
  await deleteUserProfile(input.userId).catch(error => {
    console.warn("[admin] профиль удаляемого аккаунта не удалён", error);
  });
  const revoked = await countSessions(input.userId);
  await deleteAccountCredentials(input.userId);
  if (!deleted.sessions) deleted.sessions = revoked;

  await recordAudit({
    action: "user.deleted",
    actorType: "admin",
    actorId: input.actor.id,
    actorLabel: input.actor.email,
    target: input.userId,
    targetLabel: preview.user.email,
    ...(input.ip ? { ip: input.ip } : {}),
    details: {
      mode: input.mode,
      reason: (input.reason ?? "").slice(0, 500),
      transferredTo: input.mode === "account" ? owner : null,
      email: preview.user.email,
      deleted,
      ...(jobId ? { jobId } : {}),
    },
  });

  return {
    ok: true,
    mode: input.mode,
    deleted,
    jobId,
    queued,
    message:
      input.mode === "account"
        ? "Вход удалён, проекты и файлы переданы " + (owner === PLATFORM_OWNER_ID ? "платформе" : "получателю") + "."
        : "Аккаунт и его данные удалены" + (queued ? ", файлы убираются в фоне." : "."),
  };
}

/** Для маршрутов: подпись получателя-платформы в ответе. */
export function platformOwnerLabel() {
  return { id: PLATFORM_OWNER_ID, email: platformOwnerEmail() };
}
