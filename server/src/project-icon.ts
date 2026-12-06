/**
 * Идентификаторы иконок проекта. Список один на сервер и панель: сервер проверяет значение,
 * поэтому в базе не появляется строка, которую интерфейс не умеет нарисовать, а панель не
 * придумывает иконки, которых нет в этом списке.
 */
export const PROJECT_ICON_IDS = [
  "globe",
  "shopping-bag",
  "briefcase",
  "layout-dashboard",
  "smartphone",
  "gamepad-2",
  "bot",
] as const;

export type ProjectIconId = (typeof PROJECT_ICON_IDS)[number];

export function isProjectIcon(value: string): value is ProjectIconId {
  return (PROJECT_ICON_IDS as readonly string[]).includes(value);
}
