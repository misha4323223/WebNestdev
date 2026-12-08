import type { PluralCatalog } from "../../types";

/** Английские формы: point/points. */
export const plurals: PluralCatalog = {
  "layout.topbar.points": { one: "{count} point", other: "{count} points" },
  "agent.tasks.added": { one: "{count} task added to TASKS.md", few: "{count} tasks added to TASKS.md", other: "{count} tasks added to TASKS.md" },
  "changes.files": { one: "{count} file", other: "{count} files" },
  "changes.points": { one: "{count} point", other: "{count} points" },
  "hosting.functions": { one: "{count} function", other: "{count} functions" },
  "hosting.jobs": { one: "{count} job", other: "{count} jobs" },
  "hosting.filesLimit": { one: "up to {count} file", other: "up to {count} files" },
  "hosting.keepReleases": { one: "keeps {count} release", other: "keeps {count} releases" },
  "hosting.releaseFiles": { one: "{count} file", other: "{count} files" },
  "seo.chunks": { one: " · index, {count} chunk", other: " · index, {count} chunks" },
  "agent.bookmarks.requests": { one: "{count} request", other: "{count} requests" },
  "agent.unit.actions": { one: "{count} action", other: "{count} actions" },
  "agent.unit.steps": { one: "{count} step", other: "{count} steps" },
  "agent.unit.lines": { one: "{count} line", other: "{count} lines" },
  "agent.unit.items": { one: "{count} item", other: "{count} items" },
  "files.lines": { one: "{count} line", few: "{count} lines", many: "{count} lines", other: "{count} lines" },
};
