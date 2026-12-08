/**
 * Область проверки: относится ли правка к тому приложению, которое собирает и запускает
 * предпросмотр.
 *
 * Конвейер проверки — это один проект: typecheck, `npm run build`, тесты, `preview.start`,
 * `project.verify` и Chromium. Он не собирает посторонние приложения внутри репозитория. Правка
 * Expo-приложения в подкаталоге (`mobile/`, `apps/app`) поэтому не могла пройти ни одной его
 * ступенью: веб-корень оставался прежним, а запуск считал проверку проваленной, трижды просил
 * модель «исправить сборку» и заканчивался ошибкой уже после написанного ответа.
 *
 * Здесь изменение относится к отдельному приложению только тогда, когда это можно утверждать:
 * каталог приложения известен (`findExpoApps`), и **все** изменённые файлы лежат внутри него. Один
 * файл веб-корня возвращает проверку к обычному конвейеру — пропустить настоящую сборку из-за
 * соседней мобильной правки нельзя.
 */

/** Найденные каталоги приложений: относительные, от корня проекта. */
export type SeparateChangeScope = {
  /** Каталоги приложений, внутри которых лежат все изменения. */
  directories: string[];
  /** Изменённые файлы, ради которых проверка веб-корня не применима. */
  files: string[];
};

/** Сколько каталогов называть в заметке: длинный список не помогает модели выбрать проверку. */
const MAX_DIRECTORIES = 3;
const MAX_DIRECTORY_CHARS = 80;

/** Путь модели — относительный, но `./`, `//` и `\` в нём встречаются. */
function normalizeTarget(value: string) {
  const trimmed = String(value ?? "").trim().replace(/\\/g, "/");
  if (!trimmed) return "";
  const collapsed = trimmed.replace(/^\.\//, "").replace(/\/+/g, "/").replace(/^\/+/, "");
  if (!collapsed || collapsed === ".") return "";
  // `..` выводит за пределы известного каталога: такой файл считается относящимся к корню.
  if (collapsed.split("/").some(segment => segment === "..")) return "";
  return collapsed;
}

/** Лежит ли файл внутри каталога (или совпадает с ним). */
export function insideDirectory(file: string, directory: string) {
  const target = normalizeTarget(file);
  const root = normalizeTarget(directory);
  if (!target || !root) return false;
  return target === root || target.startsWith(root + "/");
}

/**
 * Отдельное приложение, которое покрывает все изменения, — или `null`, если изменение относится к
 * веб-корню (или приложений в проекте нет).
 */
export function separateChangeScope(
  files: Iterable<string>,
  appDirectories: readonly string[],
): SeparateChangeScope | null {
  const apps = [...new Set(appDirectories.map(normalizeTarget))].filter(directory => directory && directory !== ".");
  if (!apps.length) return null;
  const changed = [...new Set([...files].map(normalizeTarget))].filter(Boolean);
  if (!changed.length) return null;
  const owners = changed.map(file => apps.find(directory => insideDirectory(file, directory)));
  // Хотя бы один файл вне отдельного приложения — проверка веб-корня остаётся обязательной.
  if (owners.some(owner => !owner)) return null;
  const directories = [...new Set(owners as string[])];
  return { directories, files: changed };
}

function directoryList(scope: SeparateChangeScope) {
  return scope.directories
    .slice(0, MAX_DIRECTORIES)
    .map(directory => {
      const value = directory.length > MAX_DIRECTORY_CHARS ? directory.slice(0, MAX_DIRECTORY_CHARS - 1) + "…" : directory;
      return value + "/";
    })
    .join(", ") + (scope.directories.length > MAX_DIRECTORIES ? " и ещё " + (scope.directories.length - MAX_DIRECTORIES) : "");
}

/** Причина для пометки рядом с финальным ответом: что именно не покрыто веб-проверкой. */
export function separateScopeReason(scope: SeparateChangeScope) {
  return "изменения относятся к отдельному приложению «" + directoryList(scope) +
    "», которое веб-сборка и предпросмотр не собирают и не запускают";
}

/**
 * Заметка модели: конвейер веб-корня эту правку не проверяет. Проверять её нужно своим каталогом,
 * а не повторять `project.verify` по чужому корню.
 */
export function separateScopeNotice(scope: SeparateChangeScope) {
  return "WEB VERIFICATION NOT APPLICABLE: every changed file is inside a separate app (" + directoryList(scope) + "), " +
    "which the web build and the Preview do not build or serve, so the web pipeline proves nothing about it. " +
    "Its own check (project.check with dir) has already run and its result is in this conversation: typecheck, plus a web build for an Expo app. " +
    "Do not call project.verify or browser.runtime for this app and do not claim that it runs. " +
    "Run project.check with dir again after further edits, and finish the task saying plainly that this app was checked and built for web but not run on a device; a real device or APK build is expo.build.";
}
