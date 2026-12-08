import type { PluralCatalog } from "../../types";

/** Русские формы: 1 точка, 2 точки, 5 точек. */
export const plurals: PluralCatalog = {
  "layout.topbar.points": { one: "{count} точка", few: "{count} точки", many: "{count} точек", other: "{count} точек" },
  "agent.tasks.added": {
    one: "Добавлена {count} задача в TASKS.md",
    few: "Добавлено {count} задачи в TASKS.md",
    many: "Добавлено {count} задач в TASKS.md",
    other: "Добавлено {count} задач в TASKS.md",
  },
  "agent.unit.actions": {
    one: "{count} действие",
    few: "{count} действия",
    many: "{count} действий",
    other: "{count} действий",
  },
  "agent.unit.steps": {
    one: "{count} шаг",
    few: "{count} шага",
    many: "{count} шагов",
    other: "{count} шагов",
  },
  "agent.unit.lines": {
    one: "{count} строка",
    few: "{count} строки",
    many: "{count} строк",
    other: "{count} строк",
  },
  "agent.unit.items": {
    one: "{count} элемент",
    few: "{count} элемента",
    many: "{count} элементов",
    other: "{count} элементов",
  },
  "changes.files": { one: "{count} файл", few: "{count} файла", many: "{count} файлов", other: "{count} файлов" },
  "hosting.functions": {
    one: "{count} функция",
    few: "{count} функции",
    many: "{count} функций",
    other: "{count} функций",
  },
  "hosting.jobs": {
    one: "{count} задание",
    few: "{count} задания",
    many: "{count} заданий",
    other: "{count} заданий",
  },
  "hosting.filesLimit": {
    one: "до {count} файла",
    few: "до {count} файлов",
    many: "до {count} файлов",
    other: "до {count} файлов",
  },
  "hosting.keepReleases": {
    one: "храним {count} версию",
    few: "храним {count} версии",
    many: "храним {count} версий",
    other: "храним {count} версий",
  },
  "hosting.releaseFiles": {
    one: "{count} файл",
    few: "{count} файла",
    many: "{count} файлов",
    other: "{count} файлов",
  },
  "seo.chunks": { one: " · index, {count} кусок", few: " · index, {count} куска", many: " · index, {count} кусков", other: " · index, {count} кусков" },
  "changes.points": { one: "{count} точка", few: "{count} точки", many: "{count} точек", other: "{count} точек" },
  "agent.bookmarks.requests": {
    one: "{count} запрос",
    few: "{count} запроса",
    many: "{count} запросов",
    other: "{count} запросов",
  },
  "files.lines": { one: "{count} строка", few: "{count} строки", many: "{count} строк", other: "{count} строк" },
};
