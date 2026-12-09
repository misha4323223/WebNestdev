/**
 * Почему проверка не прошла — по её выводу, а не по настроению.
 *
 * `project.check` брал первую непустую строку stderr как причину. У `expo lint` эта строка —
 * предупреждение `No ESLint config found. Configuring automatically.`, хотя настоящая причина в
 * другом: линтера нет в зависимостях, а `npm install eslint` не может выйти в сеть. Агент получал
 * «исправьте первую ошибку в выводе» там, где исправлять код не нужно.
 *
 * Классификатор различает три исхода и не подменяет один другим:
 *
 * - `code` — линтер или tsc действительно нашли ошибку в исходниках (есть `файл:строка`);
 * - `missing_tool` — объявленного инструмента или пакета нет, либо установке отказала сеть
 *   (`EAI_AGAIN`, `ENOTFOUND`, `EUSAGE`, `Missing: … from lock file`, `command not found`);
 * - `environment` — проверка не дошла до вывода: таймаут, сигнал, OOM, нет места на диске.
 *
 * Ошибки линтера тоже приходят как `error` в stderr, поэтому «взять строку с error» было бы
 * обратной ошибкой: настоящая ошибка кода исчезла бы из причины. Здесь исходы разделены явно и
 * покрыты тестами на реальные строки из логов.
 */

export type CheckFailureKind = "code" | "missing_tool" | "environment";

export type CheckFailure = {
  kind: CheckFailureKind;
  /** Строка, называющая причину. Для `missing_tool` — строка npm или шелла, а не предупреждение. */
  reason: string;
  /** Что делать дальше: совет не должен отправлять агента править код там, где его нет. */
  nextAction: string;
};

export type CheckOutput = {
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  signal?: string | null;
  /** Ошибка запуска (исключение из песочницы); тогда вывода может не быть вовсе. */
  error?: string;
};

const ENVIRONMENT_PATTERNS: RegExp[] = [
  /ETIMEDOUT/i,
  /\btimed? ?out\b/i,
  /\btimeout\b/i,
  /SIGKILL|SIGTERM|SIGSEGV|SIGABRT/,
  /JavaScript heap out of memory/i,
  /out of memory|Cannot allocate memory|\bENOMEM\b/i,
  /no space left|\bENOSPC\b/i,
  /Killed/,
  /docker: Error response|Cannot connect to the Docker daemon|no such image/i,
];

/** Строки, которые называют отсутствующий инструмент или недоступную сеть. */
const MISSING_TOOL_PATTERNS: RegExp[] = [
  /EAI_AGAIN|ENOTCACHED|ENOTFOUND|ECONNREFUSED|ENETUNREACH/i,
  /npm (?:error|ERR!) code EUSAGE/i,
  /lock file does not satisfy/i,
  /Missing: .* from lock file/i,
  /`?npm ci`? can only install packages when/i,
  /command not found/i,
  /is not recognized as an internal or external command/i,
  /: not found$/,
  /No ESLint config found/i,
  /Cannot find (?:module|package) '(?:eslint|@biomejs\/biome|expo|prettier)'/i,
];

/** Строка кода: `src/a.ts(3,7)`, `src/a.ts:3:7`. */
const CODE_LINE = /(?:^|\s)\S+\.(?:[cm]?[jt]sx?|vue|svelte|css|json)\(\d+,\d+\)|(?:^|\s)\S+\.(?:[cm]?[jt]sx?|vue|svelte):\d+:\d+/m;
/**
 * ESLint в формате stylish печатает путь отдельной строкой, а позицию — следующей (`  3:7  error …`).
 * Без этого случая реальная ошибка линтера считалась «провалом без строки с файлом».
 */
const SOURCE_PATH_LINE = /^(?:\/|\.{0,2}\/)?[\w@.\-/\\]+\.(?:[cm]?[jt]sx?|vue|svelte|css|json)$/;
const POSITION_LINE = /^\d+:\d+\s+(?:error|warning)\b/;

/** Первая строка, которая называет место ошибки: `файл:строка` или путь и позиция на следующей строке. */
function codeLocation(lines: string[]): string | undefined {
  for (const [index, line] of lines.entries()) {
    if (CODE_LINE.test(line)) return line;
    if (!SOURCE_PATH_LINE.test(line)) continue;
    const next = lines[index + 1];
    return next && POSITION_LINE.test(next) ? line + ": " + next : line;
  }
  return undefined;
}

/**
 * Строка npm или шелла важнее предупреждения линтера: именно в ней названа сеть или отсутствующий
 * пакет. Если такой строки нет, годится первая содержательная.
 */
function missingReason(lines: string[]) {
  const npm = lines.find(line => /npm (?:error|ERR!)/i.test(line));
  if (npm) return npm;
  const shell = lines.find(line => /not found|command not found|No ESLint config found/i.test(line));
  if (shell) return shell;
  return lines[0] ?? "";
}

function environmentReason(lines: string[], signal?: string | null) {
  if (signal) return "проверка прервана сигналом " + signal;
  const matched = lines.find(line => ENVIRONMENT_PATTERNS.some(pattern => pattern.test(line)));
  return matched ?? (lines[0] || "проверка не дошла до вывода");
}

function clip(line: string, limit = 300) {
  const text = line.trim();
  return text.length > limit ? text.slice(0, limit) + "…" : text;
}

function linesOf(output: CheckOutput) {
  return `${output.stderr ?? ""}\n${output.stdout ?? ""}`
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean);
}

/**
 * Три исхода одного провала. `error` (исключение запуска) считается окружением: команда не
 * выполнилась, исходников это не характеризует.
 */
export function classifyCheckFailure(output: CheckOutput): CheckFailure {
  const lines = linesOf(output);
  if (output.error?.trim()) {
    return {
      kind: "environment",
      reason: clip(output.error),
      nextAction:
        "Проверка не выполнилась: " + clip(output.error) +
        ". Устраните причину и повторите project.check; это не ошибка кода.",
    };
  }
  if (output.signal || lines.some(line => ENVIRONMENT_PATTERNS.some(pattern => pattern.test(line)))) {
    return {
      kind: "environment",
      reason: clip(environmentReason(lines, output.signal)),
      nextAction:
        "Проверка не дошла до вывода: " + clip(environmentReason(lines, output.signal)) +
        ". Уменьшите объём проверки или повторите позже; ошибку в исходниках это не доказывает.",
    };
  }
  if (lines.some(line => MISSING_TOOL_PATTERNS.some(pattern => pattern.test(line)))) {
    const reason = clip(missingReason(lines));
    return {
      kind: "missing_tool",
      reason,
      nextAction:
        "Это не ошибка кода: не хватает установленного инструмента, пакета или сети (" + reason +
        "). Поставьте зависимости через npm.install или настройте проверку; " +
        "если линтер объявлен, но отсутствует в замке — это состояние проекта, а не ошибка правок.",
    };
  }
  const codeLine = codeLocation(lines);
  const reason = clip(codeLine ?? lines[0] ?? "exit code " + (output.exitCode ?? "?"));
  return {
    kind: "code",
    reason,
    nextAction:
      codeLine
        ? "Исправьте первую ошибку в выводе и запустите project.check снова. Не считайте сборку доказательством типов."
        : "Проверка завершилась ошибкой без строки с файлом и позицией. Прочитайте вывод целиком: это может быть настройка проекта, а не правка.",
  };
}
