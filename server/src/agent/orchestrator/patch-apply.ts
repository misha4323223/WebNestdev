import { splitLines } from "../../changes/diff.js";

/**
 * Applying a writer's diff to the project.
 *
 * A writer works on its own copy of the project, so the main worktree is unchanged while it
 * runs. When the writer finishes, its result is a standard unified diff against the copy's
 * starting state. This module applies that diff to the project only if the project still has
 * exactly the starting content: a changed base line is a merge conflict, not something to
 * overwrite. That is the whole merge rule, and it is testable without a sandbox.
 */
export type PatchApplied = { ok: true; text: string } | { ok: false; reason: string };

type Hunk = {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: string[];
};

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function parseHunks(patch: string): Hunk[] | { error: string } {
  const lines = patch.split("\n");
  const hunks: Hunk[] = [];
  let index = 0;
  while (index < lines.length) {
    const header = HUNK_RE.exec(lines[index]);
    if (!header) {
      index++;
      continue;
    }
    const hunk: Hunk = {
      oldStart: Number(header[1]),
      oldCount: header[2] === undefined ? 1 : Number(header[2]),
      newStart: Number(header[3]),
      newCount: header[4] === undefined ? 1 : Number(header[4]),
      lines: [],
    };
    index++;
    while (index < lines.length && !lines[index].startsWith("@@")) {
      const line = lines[index];
      // The trailing empty element after the final newline is not part of the patch.
      if (!line) {
        index++;
        continue;
      }
      const marker = line[0];
      if (marker !== " " && marker !== "+" && marker !== "-") {
        return { error: "строка " + (index + 1) + " не является строкой хунка: " + line.slice(0, 40) };
      }
      hunk.lines.push(line);
      index++;
    }
    let oldSeen = 0;
    let newSeen = 0;
    for (const line of hunk.lines) {
      if (line[0] !== "+") oldSeen++;
      if (line[0] !== "-") newSeen++;
    }
    if (oldSeen !== hunk.oldCount || newSeen !== hunk.newCount) {
      return { error: "хунк @" + hunk.newStart + " не совпадает по числу строк" };
    }
    hunks.push(hunk);
  }
  return hunks.length ? hunks : { error: "в патче нет хунков" };
}

/**
 * Applies a patch produced by `unifiedPatch` to `beforeText`. The result must be the whole file
 * after the change; a caller can compare it with the writer's own result as a second check.
 * A unified diff does not carry the file's final-newline flag, so the caller passes the expected
 * result when it needs that byte preserved; otherwise the source file's flag is kept.
 */
export function applyUnifiedPatch(beforeText: string, patch: string, expectedAfter?: string): PatchApplied {
  const parsed = parseHunks(patch);
  if ("error" in parsed) return { ok: false, reason: parsed.error };
  const before = splitLines(beforeText);
  const output: string[] = [];
  let cursor = 0;

  for (const hunk of parsed) {
    // A hunk with zero old lines inserts at a 0-based position; otherwise the header is 1-based.
    const start = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    if (start < cursor || start > before.length) {
      return { ok: false, reason: "хунк начинается вне файла: @" + hunk.newStart };
    }
    while (cursor < start) output.push(before[cursor++]);
    for (const line of hunk.lines) {
      const text = line.slice(1);
      const marker = line[0];
      if (marker === " ") {
        if (before[cursor] !== text) {
          return {
            ok: false,
            reason: "контекст не совпадает в строке " + (cursor + 1),
          };
        }
        output.push(text);
        cursor++;
      } else if (marker === "-") {
        if (before[cursor] !== text) {
          return {
            ok: false,
            reason: "удаляемая строка не совпадает в строке " + (cursor + 1),
          };
        }
        cursor++;
      } else {
        output.push(text);
      }
    }
  }

  while (cursor < before.length) output.push(before[cursor++]);
  const trailing = expectedAfter !== undefined ? expectedAfter.endsWith("\n") : beforeText.endsWith("\n");
  return { ok: true, text: output.join("\n") + (output.length && trailing ? "\n" : "") };
}
