/**
 * Корневые файлы проекта делятся на секции, как в Replit: обычные файлы и папки идут
 * сверху, а «Файлы пакетов» (манифесты зависимостей, lock-файлы, node_modules) и
 * «Файлы конфигурации» (настройки сборки и запуска) выносятся отдельными группами.
 *
 * Правила только для имён в корне проекта: во вложенных папках группировка не нужна.
 */
export type FileGroup = "packager" | "config";

const PACKAGER_NAMES = new Set([
  "node_modules",
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "requirements.txt",
  "pyproject.toml",
  "poetry.lock",
  "Pipfile",
  "Pipfile.lock",
  "go.mod",
  "go.sum",
  "Cargo.toml",
  "Cargo.lock",
  "Gemfile",
  "Gemfile.lock",
  "composer.json",
  "composer.lock",
]);

const CONFIG_NAMES = new Set([
  ".replit",
  ".gitignore",
  ".npmrc",
  ".nvmrc",
  ".node-version",
  ".python-version",
  ".editorconfig",
  "nestdev.functions.json",
  "biome.json",
]);

const CONFIG_PATTERN = /^(?:vite|next|astro|nuxt|svelte|postcss|tailwind|eslint|webpack|rollup)\.config\.[cm]?[jt]s$|^tsconfig(?:\.[\w-]+)?\.json$/i;

export function fileGroup(name: string): FileGroup | null {
  if (PACKAGER_NAMES.has(name)) return "packager";
  if (CONFIG_NAMES.has(name) || CONFIG_PATTERN.test(name)) return "config";
  return null;
}
