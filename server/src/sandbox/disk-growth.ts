/**
 * Может ли команда терминала добавить байты на диск.
 *
 * Тормоз диска (`disk-guard.ts`) вызывается перед растущей операцией. Для отдельных
 * инструментов это известно по имени (`npm.install`, `git.pull`), а `terminal.exec` —
 * произвольная оболочка. Поэтому решение принимается по тексту команды: установка пакетов,
 * сборка, распаковка, скачивание и копирование блокируются, а уборка (`rm`, `find -delete`,
 * `truncate -s 0`) и чтение — нет. Без этого исключения с полного диска нельзя было бы убрать
 * мусор, и занятость осталась бы высокой навсегда.
 *
 * Правило одностороннее: блокируется только узнанный рост, незнакомая команда считается
 * безопасной. Самописный скрипт сборки (`bash build.sh`) так может проскочить, но обратная
 * ошибка — запрет уборки и чтения — вреднее: она оставила бы диск заполненным навсегда.
 */

/** Оболочки, у которых `-c` содержит команду: её нужно разобрать, а не считать флагом. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ash", "ksh"]);

/** Префиксы, которые не меняют смысл команды: `sudo npm ci` — это всё равно `npm ci`. */
const PREFIX_HEADS = new Set([
  "sudo",
  "env",
  "command",
  "nohup",
  "time",
  "nice",
  "exec",
  "builtin",
  "timeout",
  "xargs",
]);

/** Флаги префиксов, у которых следующий аргумент — значение, а не команда. */
const PREFIX_VALUE_FLAGS: Record<string, Set<string>> = {
  sudo: new Set([
    "-u", "--user", "-g", "--group", "-p", "--prompt", "-C", "--close-from",
    "-h", "--host", "-r", "--role", "-t", "--type", "-U", "--other-user",
  ]),
  timeout: new Set(["-s", "--signal", "-k", "--kill-after"]),
  nice: new Set(["-n", "--adjustment"]),
  xargs: new Set([
    "-n", "--max-args", "-P", "--max-procs", "-I", "--replace", "-L", "--max-lines",
    "-s", "--max-chars", "-d", "--delimiter", "-E", "-a", "--arg-file", "-e",
  ]),
};

/** Установка зависимостей у менеджеров пакетов. */
const INSTALL_SUBCOMMANDS = new Set([
  "install",
  "i",
  "ci",
  "add",
  "update",
  "upgrade",
  "rebuild",
  "dedupe",
  "import",
  "exec",
  "create",
  "dlx",
]);

/** Скрипты package.json, которые пишут артефакты сборки. */
const GROWTH_SCRIPTS = new Set([
  "build",
  "compile",
  "bundle",
  "dist",
  "prepare",
  "prepublish",
  "prepublishonly",
  "postinstall",
  "install",
]);

/** Системы сборки: почти любой их запуск пишет `dist`, `target`, `build` или кэш. */
const BUILD_SYSTEMS = new Set([
  "make",
  "gmake",
  "cmake",
  "ninja",
  "meson",
  "bazel",
  "mvn",
  "mvnw",
  "gradle",
  "gradlew",
  "ant",
  "sbt",
]);

/** Компиляторы: пишут объектные файлы и бинарники. */
const COMPILERS = new Set(["rustc", "gcc", "g++", "cc", "clang", "clang++", "ld", "javac", "kotlinc", "scalac"]);

/** Пакетные сборщики: без исключений пишут результат на диск. */
const BUNDLERS = new Set(["webpack", "rollup", "esbuild", "tsup", "swc"]);

function baseName(value: string): string {
  return value.replace(/^.*\//, "");
}

/**
 * Режет строку на простые команды по `;`, `&&`, `||`, `|`, `&` и переводам строк, не трогая
 * операторы внутри кавычек. Перенаправления (`2>&1`, `&>`) остаются частью команды.
 */
function splitSegments(command: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let index = 0; index < command.length; index++) {
    const char = command[index]!;
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === "\\" && quote !== "'") {
      current += char;
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === "&" && command[index + 1] === ">") {
      current += "&>";
      index++;
      continue;
    }
    if (char === "&" && command[index - 1] === ">") {
      current += char;
      continue;
    }
    if (char === "&" && command[index + 1] === "&") {
      parts.push(current);
      current = "";
      index++;
      continue;
    }
    if (char === "|" && (command[index + 1] === "|" || command[index + 1] === "&")) {
      parts.push(current);
      current = "";
      index++;
      continue;
    }
    if (char === ";" || char === "|" || char === "&" || char === "\n" || char === "\r") {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts.map(part => part.trim()).filter(Boolean);
}

/** Слова одной команды с учётом кавычек и экранирования. */
function splitWords(segment: string): string[] {
  const words: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let started = false;
  for (let index = 0; index < segment.length; index++) {
    const char = segment[index]!;
    if (escaped) {
      current += char;
      escaped = false;
      started = true;
      continue;
    }
    if (char === "\\" && quote !== "'") {
      escaped = true;
      started = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      started = true;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) {
        words.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }
  if (started) words.push(current);
  return words;
}

/** `(npm install)` и `{ npm install; }` — та же команда в подоболочке или группе. */
function stripGrouping(words: string[]): string[] {
  if (!words.length) return words;
  const copy = words.slice();
  copy[0] = copy[0]!.replace(/^\(+/, "").replace(/^\{+/, "");
  copy[copy.length - 1] = copy[copy.length - 1]!.replace(/\)+$/, "").replace(/\}+$/, "");
  return copy.filter(Boolean);
}

/** Снимает `sudo`, `env`, `timeout 5m`, `VAR=value` и прочие обёртки. */
function stripPrefixes(words: string[]): string[] {
  const rest = words.slice();
  for (;;) {
    while (rest.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0]!)) rest.shift();
    if (!rest.length) return rest;
    const head = baseName(rest[0]!).toLowerCase();
    if (!PREFIX_HEADS.has(head)) return rest;
    rest.shift();
    const valueFlags = PREFIX_VALUE_FLAGS[head];
    while (rest.length && rest[0]!.startsWith("-")) {
      const flag = rest.shift()!;
      if (valueFlags?.has(flag) && rest.length) rest.shift();
    }
    // У `timeout` перед командой стоит обязательная длительность.
    if (head === "timeout" && rest.length && !rest[0]!.startsWith("-")) rest.shift();
  }
}

/** `tsc -v` и `make --version` ничего не пишут: это справка, а не сборка. */
function isVersionOnly(args: string[]): boolean {
  return args.length === 2 && /^(--version|-v|-V|--help|-h)$/.test(args[1]!);
}

/** Строка после `bash -c` / `sh -lc`: её нужно разобрать как отдельную команду. */
function shellText(args: string[]): string | null {
  for (let index = 1; index < args.length; index++) {
    const word = args[index]!;
    if (word === "--") break;
    if (word === "-c" || /^-[A-Za-z]*c[A-Za-z]*$/.test(word)) return args[index + 1] ?? null;
  }
  return null;
}

/** Хвост после `find -exec`: команда, которую find запускает для каждого файла. */
function execTail(args: string[]): string[] | null {
  const index = args.findIndex(word => ["-exec", "-execdir", "-ok", "-okdir"].includes(word));
  if (index < 0) return null;
  const tail: string[] = [];
  for (let position = index + 1; position < args.length; position++) {
    const word = args[position]!;
    if (word === ";" || word === "+") break;
    tail.push(word);
  }
  return tail.length ? tail : null;
}

/** Первый аргумент, не похожий на флаг: `vite --config x build` → `build`. */
function firstPositional(args: string[]): string {
  for (let index = 1; index < args.length; index++) {
    if (!args[index]!.startsWith("-")) return args[index]!.toLowerCase();
  }
  return "";
}

function growsWithNpm(args: string[]): boolean {
  const known = new Set([...INSTALL_SUBCOMMANDS, "run"]);
  const index = args.findIndex((word, position) => position > 0 && known.has(word.toLowerCase()));
  if (index < 0) return false;
  const sub = args[index]!.toLowerCase();
  if (sub === "run") return GROWTH_SCRIPTS.has((args[index + 1] ?? "").toLowerCase());
  return INSTALL_SUBCOMMANDS.has(sub);
}

function growsWithYarn(args: string[]): boolean {
  const positional = args.slice(1).filter(word => !word.startsWith("-"));
  const first = (positional[0] ?? "").toLowerCase();
  // `yarn` без аргументов ставит зависимости.
  if (!first) return true;
  if (first === "run") return GROWTH_SCRIPTS.has((positional[1] ?? "").toLowerCase());
  return INSTALL_SUBCOMMANDS.has(first) || GROWTH_SCRIPTS.has(first);
}

function growsWithBun(args: string[]): boolean {
  const positional = args.slice(1).filter(word => !word.startsWith("-"));
  const first = (positional[0] ?? "").toLowerCase();
  if (INSTALL_SUBCOMMANDS.has(first) || first === "create") return true;
  if (first === "run") return GROWTH_SCRIPTS.has((positional[1] ?? "").toLowerCase());
  return first === "build";
}

function growsWithPython(args: string[]): boolean {
  for (let index = 1; index < args.length; index++) {
    const word = args[index]!;
    if (word === "-m") {
      const module = (args[index + 1] ?? "").toLowerCase();
      if (module === "pip") return ["install", "download"].includes((args[index + 2] ?? "").toLowerCase());
      if (["build", "venv", "virtualenv", "ensurepip"].includes(module)) return true;
    }
    if (/setup\.py$/i.test(word)) {
      const action = (args[index + 1] ?? "").toLowerCase();
      if (["install", "build", "sdist", "bdist_wheel", "develop"].includes(action)) return true;
    }
  }
  return false;
}

function growsWithCurl(args: string[]): boolean {
  return args.some(word => {
    if (word === "-o" || word === "-O") return true;
    if (/^(--output|--remote-name|--remote-name-all)$/.test(word)) return true;
    if (word.startsWith("--output=")) return true;
    // Склеенные короткие флаги: `-sSLo file`.
    return /^-[A-Za-z]*[oO][A-Za-z]*$/.test(word);
  });
}

function growsWithWget(args: string[]): boolean {
  if (args.includes("--spider")) return false;
  for (let index = 1; index < args.length; index++) {
    if (args[index] === "-O" && args[index + 1] === "-") return false;
    if (args[index] === "--output-document=-") return false;
  }
  return true;
}

function growsWithFind(args: string[], depth: number): boolean {
  const tail = execTail(args);
  return tail ? segmentGrowsDisk(tail, depth + 1) : false;
}

/**
 * Одна простая команда. `depth` ограничивает разбор вложенных оболочек (`bash -c`), чтобы
 * испорченная строка не ушла в бесконечную рекурсию.
 */
function segmentGrowsDisk(rawWords: string[], depth: number): boolean {
  if (depth > 4) return false;
  const rest = stripPrefixes(stripGrouping(rawWords));
  if (!rest.length) return false;

  const head = baseName(rest[0]!).toLowerCase();
  const args = rest;
  if (isVersionOnly(args)) return false;

  if (SHELLS.has(head) || head === "eval") {
    const inner = head === "eval" ? args.slice(1).join(" ") : shellText(args);
    return inner ? commandGrowsDisk(inner, depth + 1) : false;
  }
  if (head === "find") return growsWithFind(args, depth);
  if (head === "npx") return true;
  if (head === "npm" || head === "pnpm") return growsWithNpm(args);
  if (head === "yarn") return growsWithYarn(args);
  if (head === "bun" || head === "bunx") return head === "bunx" || growsWithBun(args);

  if (head === "pip" || head === "pip3" || head === "pipx") {
    return ["install", "download", "upgrade"].includes((args[1] ?? "").toLowerCase());
  }
  if (["python", "python3", "py"].includes(head)) return growsWithPython(args);
  if (head === "poetry") return ["install", "add", "update"].includes((args[1] ?? "").toLowerCase());
  if (head === "uv") {
    const first = (args[1] ?? "").toLowerCase();
    if (first === "pip") return ["install", "download", "sync"].includes((args[2] ?? "").toLowerCase());
    return ["sync", "add", "run"].includes(first);
  }
  if (["conda", "mamba", "micromamba"].includes(head)) {
    return ["install", "create", "update"].includes((args[1] ?? "").toLowerCase());
  }
  if (head === "composer") return ["install", "require", "update"].includes((args[1] ?? "").toLowerCase());
  if (head === "gem") return ["install", "update"].includes((args[1] ?? "").toLowerCase());

  if (head === "cargo") {
    return ["build", "install", "fetch", "update", "run", "test", "bench"].includes((args[1] ?? "").toLowerCase());
  }
  if (head === "go") {
    const sub = (args[1] ?? "").toLowerCase();
    if (sub === "mod" && (args[2] ?? "").toLowerCase() === "download") return true;
    return ["build", "install", "get", "run", "test", "generate"].includes(sub);
  }
  if (head === "dotnet") {
    return ["build", "publish", "restore", "test", "run"].includes((args[1] ?? "").toLowerCase());
  }

  if (BUILD_SYSTEMS.has(head)) {
    // `make clean` и `mvn clean` освобождают место; сборкой считается любая другая задача.
    const tasks = args.slice(1).filter(word => !word.startsWith("-"));
    if (!tasks.length) return true;
    return tasks.some(task => !/^clean$/i.test(task));
  }
  if (head === "tsc") return !args.includes("--noEmit");
  if (COMPILERS.has(head)) return true;
  if (BUNDLERS.has(head)) return !(head === "webpack" && firstPositional(args) === "serve");
  if (head === "vite") return firstPositional(args) === "build";
  if (head === "next") return ["build", "export"].includes(firstPositional(args));
  if (head === "nuxt") return ["build", "generate"].includes(firstPositional(args));
  if (head === "astro" || head === "parcel" || head === "ng") return firstPositional(args) === "build";
  if (head === "react-scripts") return firstPositional(args) === "build";
  if (head === "svelte-kit") return ["sync", "build"].includes(firstPositional(args));
  if (head === "expo") return ["export", "prebuild"].includes(firstPositional(args));

  if (head === "curl") return growsWithCurl(args);
  if (head === "wget") return growsWithWget(args);
  if (head === "aria2c") return true;

  if (head === "git") {
    let gitArgs = args.slice(1);
    // `git -C path pull`: каталог — значение флага, а не подкоманда.
    if (gitArgs[0] === "-C") gitArgs = gitArgs.slice(2);
    const sub = (gitArgs[0] ?? "").toLowerCase();
    if (["clone", "fetch", "pull"].includes(sub)) return true;
    if (sub === "lfs" && ["pull", "fetch"].includes((gitArgs[1] ?? "").toLowerCase())) return true;
    if (sub === "submodule" && ["update", "add"].includes((gitArgs[1] ?? "").toLowerCase())) return true;
    return false;
  }

  if (head === "tar") {
    return args.some(word => /^-[A-Za-z]*[cx]/.test(word) || word === "--extract" || word === "--get" || word === "--create");
  }
  if (head === "unzip") return !args.some(word => /^-[lvtZ]/.test(word));
  if (head === "7z" || head === "7za" || head === "7zr") {
    return ["x", "e", "a"].includes((args[1] ?? "").toLowerCase());
  }
  if (head === "zip" || head === "unrar" || head === "gunzip") return true;
  if (["gzip", "bzip2", "xz", "zstd"].includes(head)) {
    return args.some(word => /^-[A-Za-z]*d/.test(word) || word === "--decompress");
  }

  if (["cp", "dd", "install", "rsync", "scp", "fallocate", "split"].includes(head)) return true;
  if (head === "truncate") {
    const index = args.findIndex(word => word === "-s" || word === "--size" || word.startsWith("--size="));
    if (index < 0) return false;
    const value = args[index] === "--size" || args[index] === "-s"
      ? (args[index + 1] ?? "")
      : (args[index]!.split("=")[1] ?? "");
    return value.startsWith("+") || Number(value.replace(/[^0-9.]/g, "")) > 0;
  }

  return false;
}

function commandGrowsDisk(command: string, depth: number): boolean {
  // Перенос строки через `\` — продолжение той же команды, а не новая.
  const text = command.replace(/\\\r?\n/g, " ").trim();
  if (!text) return false;
  return splitSegments(text).some(segment => segmentGrowsDisk(splitWords(segment), depth));
}

/**
 * `true` — команда может добавить байты и на заполненном диске должна быть остановлена.
 * `false` — уборка, чтение или незнакомая команда: не мешаем.
 */
export function commandMayGrowDisk(command: string): boolean {
  return commandGrowsDisk(command, 0);
}
