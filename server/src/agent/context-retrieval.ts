import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { getSandbox } from "../sandbox-manager.js";
import { readFileInside } from "../sandbox/path-guard.js";
import { isSecretProjectPath } from "../secrets/secret-paths.js";
import { isIgnoredProjectDir } from "../project-ignore.js";
import { getRepoIndex } from "./repo-index/build.js";
import { findRelevantFiles } from "./repo-index/query.js";
import { needsQueryExpansion } from "./repo-index/query-expansion.js";
import { rankCandidateFiles, type RankedFile } from "./context-retrieval-rank.js";

// Контекст — это аванс, а не склад. Восемь файлов и короткий фрагмент каждого дают модели
// направление, а полный текст она читает через fs.read/fs.outline уже по необходимости.
const MAX_FILES = 8;
const MAX_FILE_CHARS = 5000;
const MAX_TOTAL_CHARS = 28000;
const MAX_EXCERPT_LINES = 80;

async function collectFiles(root: string, current: string, relative: string, result: string[]) {
  if (result.length >= 1500) return;
  let entries;
  try { entries = await readdir(current, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (isIgnoredProjectDir(entry.name)) continue;
    // Секретный env-файл не попадает в контекст даже по имени: модель не должна просить его
    // содержимое и не должна получать его случайно вместе с исходниками.
    if (isSecretProjectPath(entry.name)) continue;
    const child = path.join(current, entry.name);
    const childRelative = relative ? path.posix.join(relative, entry.name) : entry.name;
    // Символическая ссылка может вести в другой проект или в /etc: в контекст она не попадает.
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) await collectFiles(root, child, childRelative, result);
    else if (entry.isFile()) {
      try {
        const info = await lstat(child);
        if (info.size <= 200_000) result.push(childRelative);
      } catch { /* файл исчез между readdir и lstat — пропускаем */ }
    }
  }
}

async function renderExcerpts(root: string, ranked: RankedFile[]): Promise<string> {
  let total = 0;
  const sections: string[] = [];
  for (const item of ranked) {
    if (item.score <= 0 && sections.length >= 4) break;
    try {
      const content = await readFileInside(root, path.join(root, item.file));
      const remaining = MAX_TOTAL_CHARS - total;
      if (remaining <= 0) break;
      const lines = content.split(/\r?\n/);
      const head = lines.slice(0, MAX_EXCERPT_LINES).join("\n");
      const excerpt = content.length <= MAX_FILE_CHARS && lines.length <= MAX_EXCERPT_LINES
        ? content
        : head.slice(0, Math.min(MAX_FILE_CHARS, remaining));
      const note = excerpt.length < content.length
        ? "\n…[показаны первые " + Math.min(lines.length, MAX_EXCERPT_LINES) + " строк из " + lines.length +
          "; остальное — через fs.read или fs.outline]…"
        : "";
      const snippet = excerpt + note;
      sections.push("FILE: " + item.file + " (" + lines.length + " строк)\n" + snippet);
      total += snippet.length;
    } catch { /* файл не читается — остальные фрагменты важнее одного */ }
  }
  return sections.join("\n\n");
}

export type RetrievalOptions = {
  /** Use the repository index when AGENT_REPO_MAP is on; failures fall back to the old lexical path. */
  repoMap?: boolean;
  /** Planner mode is read-only; it must not leave a cache file in the project. */
  useDiskCache?: boolean;
  /** Optional English keyword expansion for a Russian descriptive query; failures are ignored. */
  expandQuery?: (task: string) => Promise<string | null>;
};

export async function retrieveRelevantFiles(
  projectId: string,
  userId: string,
  task: string,
  options: RetrievalOptions = {},
): Promise<string> {
  const sandbox = await getSandbox(projectId, userId);

  if (options.repoMap) {
    try {
      // Verify the fingerprint on every run start: a run that begins right after an edit must not
      // inherit a 15-second-old in-memory map from the previous task.
      const index = await getRepoIndex(sandbox.root, {
        verify: true,
        ...(options.useDiskCache === false ? { useDiskCache: false } : {}),
      });
      // Русский описательный запрос не находит английский путь: переводим суть в ключевые слова
      // и добавляем их к исходному запросу. Исходные слова остаются, перевод только дополняет.
      let searchText = task;
      if (options.expandQuery && needsQueryExpansion(task)) {
        try {
          const expanded = await options.expandQuery(task);
          if (expanded) searchText = expanded + "\n" + task;
        } catch { /* расширение — подсказка, его сбой не должен ломать подбор файлов */ }
      }
      const matches = findRelevantFiles(index, searchText, { limit: MAX_FILES });
      if (matches.length) {
        const rendered = await renderExcerpts(
          sandbox.root,
          matches.map(item => ({ file: item.path, score: item.score })),
        );
        if (rendered) return rendered;
      }
    } catch (error) {
      // The flag must not turn a map failure into a failed run: the old lexical path is the fallback.
      console.error("Repository index retrieval failed; using lexical fallback", error);
    }
  }

  const files: string[] = [];
  await collectFiles(sandbox.root, sandbox.root, "", files);

  // Русская задача тоже даёт токены (юникод в `contextTokens`), а если ни одно слово не совпало
  // с путём, выбираются одни и те же ориентиры проекта — а не первые восемь файлов обхода.
  const ranked = rankCandidateFiles(files, task, MAX_FILES);
  const sections = await renderExcerpts(sandbox.root, ranked);
  return sections || "No relevant source files were automatically selected.";
}
