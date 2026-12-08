import { lstat } from "node:fs/promises";
import path from "node:path";

/**
 * Проверка сборкой для отдельного Expo-приложения.
 *
 * Веб-конвейер платформы собирает только корневой фронтенд, а Expo-приложение в подкаталоге
 * (`mobile/`, `apps/app`) не собирается вовсе: предпросмотр его не запускает. Живое превью для
 * него потребовало бы отдельного сервера и маршрута, поэтому проверка здесь честно узкая —
 * `expo export --platform web` в каталоге приложения. Это не телефон и не EAS: нативные модули в
 * такой сборке не работают, но импорты, ассеты, навигация и Metro-трансформация проверяются
 * по-настоящему, а ошибка приходит текстом, а не белым экраном у пользователя.
 *
 * Проверка не ставит пакеты и не ходит в сеть: нужен только локальный `expo` в `node_modules`.
 * Если веб-поддержка не объявлена (`react-dom`, `react-native-web`), это `not_configured`, а не
 * провал: типы такого проекта проверяются отдельно, а сборка — только через EAS.
 */

/** Metro на первом прогоне собирает бандл минутами: типовая проверка в 180 с его не покрывает. */
export const EXPO_WEB_EXPORT_TIMEOUT_MS = 8 * 60_000;

/** Куда складывать статику: рядом со снимками, вне git и вне публикации проекта. */
export const EXPO_WEB_EXPORT_DIR = ".webnestdev/expo-web";

type Dependencies = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

export type ExpoWebExportPlan =
  | { ok: true; command: string; outputDir: string }
  | { ok: false; reason: string; notExpo?: boolean };

function shellQuote(value: string) {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

async function isFile(target: string) {
  const info = await lstat(target).catch(() => null);
  return Boolean(info && (info.isFile() || info.isSymbolicLink()));
}

/**
 * Команда проверки или причина, по которой её нет. Решение принимается до запуска, чтобы отчёт
 * называл точную команду, а не «проверка не удалась» без объяснения.
 */
export async function expoWebExportPlan(input: {
  appRoot: string;
  sandboxRoot: string;
  packageJson: Dependencies | null;
}): Promise<ExpoWebExportPlan> {
  const deps = { ...(input.packageJson?.dependencies ?? {}), ...(input.packageJson?.devDependencies ?? {}) };
  const isExpo = Boolean(deps.expo || deps["expo-router"]);
  if (!isExpo) {
    return {
      ok: false,
      notExpo: true,
      reason: "не Expo-приложение: проверки сборкой Expo здесь нет",
    };
  }
  if (!deps["react-dom"] || !deps["react-native-web"]) {
    return {
      ok: false,
      reason:
        "веб-поддержка Expo не настроена (нет react-dom и react-native-web): собрать приложение в web нельзя. " +
        "Это не ошибка кода — типы проверены отдельно, а настоящая сборка идёт через expo.build (EAS).",
    };
  }
  const binary = path.join(input.appRoot, "node_modules", ".bin", "expo");
  if (!(await isFile(binary))) {
    return {
      ok: false,
      reason: "Expo CLI не установлен в каталоге приложения (нет node_modules/.bin/expo): выполните npm.install",
    };
  }
  const outputDir = path.join(input.sandboxRoot, EXPO_WEB_EXPORT_DIR);
  const relative = path.relative(input.appRoot, outputDir).split(path.sep).join("/") || ".";
  // Телеметрия и проверка версий ходят в сеть, которой у обычной команды в песочнице нет.
  const command =
    "EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 ./node_modules/.bin/expo export --platform web --output-dir " + shellQuote(relative);
  return { ok: true, command, outputDir };
}
