import type { WriterResult } from "../../types.js";

/**
 * Merge check after the writers finish. Because every writer owns a disjoint file set, a healthy
 * delegation has nothing to merge: the changes already sit in one worktree. What this module
 * refuses is the opposite — two writers that touched the same file, a writer that failed, or a
 * change outside the declared scope. Those are facts the main agent must see, not a silent
 * concatenation of results.
 */
export type MergeConflict = { file: string; writers: string[] };
export type OutsideScope = { file: string; writer: string };

export type MergeSummary = {
  ready: boolean;
  conflicts: MergeConflict[];
  failed: string[];
  changedFiles: string[];
  outsideScope: OutsideScope[];
};

export function mergeConflicts(results: WriterResult[]): MergeConflict[] {
  const owners = new Map<string, string[]>();
  for (const result of results) {
    for (const file of result.changedFiles) {
      const list = owners.get(file) ?? [];
      list.push(result.title);
      owners.set(file, list);
    }
  }
  return [...owners.entries()]
    .filter(([, writers]) => writers.length > 1)
    .map(([file, writers]) => ({ file, writers }))
    .sort((left, right) => left.file.localeCompare(right.file));
}

export function mergeSummary(results: WriterResult[]): MergeSummary {
  const conflicts = mergeConflicts(results);
  const failed = results.filter(result => !result.ok).map(result => result.title);
  const outsideScope: OutsideScope[] = [];
  for (const result of results) {
    const assigned = new Set(result.files);
    for (const file of result.changedFiles) {
      if (!assigned.has(file)) outsideScope.push({ file, writer: result.title });
    }
  }
  const changedFiles = [...new Set(results.flatMap(result => result.changedFiles))].sort();
  return {
    ready: conflicts.length === 0 && failed.length === 0 && outsideScope.length === 0,
    conflicts,
    failed,
    changedFiles,
    outsideScope,
  };
}
