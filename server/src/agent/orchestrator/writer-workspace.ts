import { constants } from "node:fs";
import { copyFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";
import { readFileBytesInside, writeFileInside } from "../../sandbox/path-guard.js";
import { openDirsForSandbox, openFileForSandbox } from "../../sandbox/permissions.js";
import { IGNORED_PROJECT_DIRS } from "../../project-ignore.js";
import { isSecretProjectPath } from "../../secrets/secret-paths.js";
import { invalidateRepoIndex } from "../repo-index/build.js";
import { unifiedPatch } from "../../changes/diff.js";
import { applyUnifiedPatch } from "./patch-apply.js";

/**
 * Isolation for scoped writers.
 *
 * Each writer edits its own copy of the project instead of the project itself. The copy is made
 * with `COPYFILE_FICLONE`, so a filesystem with reflink support (btrfs, xfs) makes it
 * copy-on-write and pays almost nothing; elsewhere it is a normal copy of the source files.
 * Dependencies, history and build output are not copied: a writer edits text, and a copy of
 * `node_modules` would cost more than the task itself.
 *
 * The merge is a patch, not a directory swap: before the run the writer's files are recorded,
 * after it every changed file is turned into a unified diff. The diff is applied to the project
 * only when the project still has the recorded content. A changed base is a conflict, and a
 * conflicted writer contributes nothing — a half-applied part is worse than an explicit failure.
 *
 * If the project is too large for a copy, the runner falls back to the previous shared-tree
 * execution. That fallback is reported to the main agent as `isolation: "shared"` rather than
 * being hidden.
 */
export const WRITER_WORKSPACE_DIR = ".webnestdev/writer-worktrees";
export const MAX_WORKSPACE_FILES = 20_000;
export const MAX_WORKSPACE_BYTES = 150 * 1024 * 1024;
export const MAX_WORKSPACE_FILE_BYTES = 8 * 1024 * 1024;

const SKIPPED_DIRS = new Set([...IGNORED_PROJECT_DIRS, ".webnestdev"]);

export type PreparedWriterWorkspace = {
  /** Root the writer's tools read and write; inside the project, but excluded from history. */
  root: string;
  /** The files of the assignment and their content before the writer ran. */
  before: Map<string, string | null>;
  dispose: () => Promise<void>;
};

export type WriterPatch = {
  file: string;
  before: string | null;
  after: string | null;
  patch: string;
};

export type WriterMergeConflict = { file: string; reason: string };
export type WriterMergeOutcome = { merged: string[]; conflicts: WriterMergeConflict[] };

function safeSegment(value: string) {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return (cleaned || "run").slice(0, 48);
}

async function copyProjectTree(sourceRoot: string, targetRoot: string) {
  let files = 0;
  let bytes = 0;
  const walk = async (relative: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(path.join(sourceRoot, relative), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const next = relative ? relative + "/" + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        await mkdir(path.join(targetRoot, next), { recursive: true, mode: 0o777 });
        await walk(next);
        continue;
      }
      if (!entry.isFile()) continue;
      // A copy is still inside the project, but a secret file has no reason to leave the original
      // tree even for a short-lived writer.
      if (isSecretProjectPath(next)) continue;
      const source = path.join(sourceRoot, next);
      const info = await stat(source).catch(() => null);
      if (!info?.isFile() || info.size > MAX_WORKSPACE_FILE_BYTES) continue;
      files++;
      bytes += info.size;
      if (files > MAX_WORKSPACE_FILES || bytes > MAX_WORKSPACE_BYTES) {
        throw new Error(
          "проект слишком большой для изолированной копии исполнителя: " +
            files +
            " файлов, " +
            Math.round(bytes / 1024 / 1024) +
            " МБ",
        );
      }
      const target = path.join(targetRoot, next);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o777 });
      try {
        await copyFile(source, target, constants.COPYFILE_FICLONE);
      } catch {
        // Reflink is unavailable on this filesystem; a normal copy is still a real isolation.
        await copyFile(source, target);
      }
    }
  };
  await walk("");
}

/**
 * Creates the writer's private copy. The path is inside `.webnestdev`, which the project's git
 * exclude rules already ignore, so a copy never appears in the diff or in the checkpoint.
 */
export async function createWriterWorkspace(
  projectRoot: string,
  runId: string,
  index: number,
): Promise<PreparedWriterWorkspace> {
  const root = path.join(projectRoot, WRITER_WORKSPACE_DIR, safeSegment(runId) + "-" + index);
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true, mode: 0o777 });
  try {
    await copyProjectTree(projectRoot, root);
  } catch (error) {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return {
    root,
    before: new Map(),
    dispose: async () => {
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

function textOrNull(bytes: Uint8Array | null): string | null {
  if (!bytes) return null;
  if (Buffer.from(bytes).subarray(0, 8000).includes(0)) {
    throw new Error("двоичный файл нельзя изменять исполнителем");
  }
  return Buffer.from(bytes).toString("utf8");
}

/** Records the assigned files as they are before the writer starts. */
export async function snapshotWriterFiles(
  workspace: PreparedWriterWorkspace,
  files: string[],
): Promise<PreparedWriterWorkspace> {
  for (const file of files) {
    const bytes = await readFileBytesInside(workspace.root, path.join(workspace.root, file)).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    workspace.before.set(file, textOrNull(bytes));
  }
  return workspace;
}

/**
 * Builds a patch for every file the writer actually changed. The set comes from content, not
 * from the writer's own `changedFiles` report: a failed tool call or a no-op write must not make
 * the main agent believe a file changed.
 */
export async function collectWriterPatches(workspace: PreparedWriterWorkspace): Promise<WriterPatch[]> {
  const patches: WriterPatch[] = [];
  for (const [file, before] of workspace.before) {
    const bytes = await readFileBytesInside(workspace.root, path.join(workspace.root, file)).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    const after = textOrNull(bytes);
    if (before === after) continue;
    if (before !== null && after === null) {
      // Writers have no delete tool; a missing file is a broken copy, not a merge candidate.
      throw new Error("файл «" + file + "» исчез в копии исполнителя");
    }
    const diff = unifiedPatch(file, before ?? "", after ?? "");
    if (diff.truncated) throw new Error("файл «" + file + "» слишком большой для патча");
    patches.push({ file, before, after, patch: diff.patch });
  }
  return patches;
}

/**
 * Applies one writer's patches to the project. Verification comes first: if any file has a
 * different base or the patch does not reproduce the writer's result, nothing from this writer
 * is written. That keeps a merge conflict from leaving a half-applied module behind.
 */
export async function mergeWriterPatches(
  projectRoot: string,
  patches: WriterPatch[],
): Promise<WriterMergeOutcome> {
  const conflicts: WriterMergeConflict[] = [];
  const writes: Array<{ file: string; content: string }> = [];
  for (const patch of patches) {
    const bytes = await readFileBytesInside(projectRoot, path.join(projectRoot, patch.file)).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    const current = textOrNull(bytes);
    if (patch.before === null && current !== null) {
      conflicts.push({ file: patch.file, reason: "файл уже существует в проекте" });
      continue;
    }
    if (patch.before !== null && current === null) {
      conflicts.push({ file: patch.file, reason: "файл исчез из проекта" });
      continue;
    }
    if (current !== patch.before) {
      conflicts.push({ file: patch.file, reason: "файл изменился после начала работы исполнителя" });
      continue;
    }
    const applied = applyUnifiedPatch(current ?? "", patch.patch, patch.after ?? "");
    if (!applied.ok) {
      conflicts.push({ file: patch.file, reason: applied.reason });
      continue;
    }
    if (applied.text !== (patch.after ?? "")) {
      conflicts.push({ file: patch.file, reason: "патч не воспроизводит результат исполнителя" });
      continue;
    }
    writes.push({ file: patch.file, content: applied.text });
  }
  if (conflicts.length) return { merged: [], conflicts };
  for (const write of writes) {
    const target = await writeFileInside(projectRoot, path.join(projectRoot, write.file), write.content);
    await openDirsForSandbox(projectRoot, path.dirname(target));
    await openFileForSandbox(target);
  }
  if (writes.length) invalidateRepoIndex(projectRoot);
  return { merged: writes.map(write => write.file), conflicts: [] };
}
