import { lstat } from "node:fs/promises";
import path from "node:path";
import { getSandbox } from "../sandbox-manager.js";
import { readFileInside, resolveInsideSandbox } from "../sandbox/path-guard.js";
import { runInSandbox } from "../sandbox-worker.js";
import type { DockerCommandResult } from "../sandbox/docker/types.js";
import { registerTool } from "../tool-registry.js";
import { getRepoIndex } from "../agent/repo-index/build.js";
import { affectedTests } from "../agent/test-impact.js";
import { commandSucceeded } from "../agent/verification-policy.js";

/**
 * `project.test` runs the test command the project declared, once, without installing anything.
 *
 * The tool is intentionally narrow: it does not guess a runner from source files and does not
 * append test paths to an arbitrary package script. Affected tests are returned as a list for a
 * targeted follow-up; the executed command stays the one the project owns.
 */
const MAX_OUTPUT_CHARS = 5000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_AFFECTED_TESTS = 30;
const MAX_AFFECTED_COMMAND_CHARS = 3500;
const APPENDABLE_RUNNER = /\b(?:vitest|jest|node\s+--test|tsx\s+--test)\b/i;
/** Имя скрипта из package.json: значение подставляется в команду, поэтому только имя. */
const SCRIPT_NAME = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/;
const DEFAULT_TIMEOUT_MS = 300_000;
const LOCKFILES = ["pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", "package-lock.json"] as const;
const CHANGED_FILE_LIMIT = 200;
const GIT_STATUS_TIMEOUT_MS = 5_000;

type PackageJson = {
  scripts?: Record<string, string>;
  packageManager?: string;
};

export type DetectedTestCommand = {
  status: "configured";
  kind: "node" | "python";
  command: string;
  packageManager: string;
  testScript?: string;
} | {
  status: "not_configured";
  reason: string;
};

async function exists(target: string) {
  return Boolean(await lstat(target).catch(() => null));
}

async function readPackage(root: string): Promise<PackageJson | null> {
  try {
    return JSON.parse(await readFileInside(root, path.join(root, "package.json"))) as PackageJson;
  } catch {
    return null;
  }
}

async function packageManager(root: string, pkg: PackageJson | null) {
  const declared = pkg?.packageManager?.split("@")[0];
  if (declared && ["npm", "pnpm", "yarn", "bun"].includes(declared)) return declared;
  for (const lockfile of LOCKFILES) {
    if (await exists(path.join(root, lockfile))) return lockfile.startsWith("pnpm") ? "pnpm" : lockfile.startsWith("yarn") ? "yarn" : lockfile.startsWith("bun") ? "bun" : "npm";
  }
  return "npm";
}

/**
 * Pick the project's own test entry point. A missing `scripts.test` is reported as
 * `not_configured` instead of silently running a tool that the project never chose.
 *
 * `requested` — точное имя скрипта, когда `scripts.test` нет (например `test:web`): проект
 * объявил этот скрипт сам, и запускается он, а не угаданный раннер.
 */
export async function detectTestCommand(root: string, cwd = root, requested = ""): Promise<DetectedTestCommand> {
  const pkg = await readPackage(cwd);
  const wanted = requested.trim();
  if (wanted) {
    const declared = typeof pkg?.scripts?.[wanted] === "string" ? pkg.scripts[wanted].trim() : "";
    if (!declared) {
      const available = Object.keys(pkg?.scripts ?? {}).filter(name => /^test\b/i.test(name));
      return {
        status: "not_configured",
        reason:
          "В package.json нет скрипта «" + wanted + "». " +
          (available.length
            ? "Тестовые скрипты проекта: " + available.join(", ") + "."
            : "Других скриптов с именем на test тоже нет.") +
          " Передайте точное имя в script или добавьте scripts.test.",
      };
    }
    const manager = await packageManager(cwd, pkg);
    return {
      status: "configured",
      kind: "node",
      command: manager === "bun" ? "bun run " + wanted : manager + " run " + wanted,
      packageManager: manager,
      testScript: declared,
    };
  }
  const script = typeof pkg?.scripts?.test === "string" ? pkg.scripts.test.trim() : "";
  if (script) {
    const manager = await packageManager(cwd, pkg);
    return {
      status: "configured",
      kind: "node",
      command: manager === "bun" ? "bun run test" : manager + " test",
      packageManager: manager,
      testScript: script,
    };
  }

  const python =
    (await exists(path.join(cwd, "pytest.ini"))) ||
    (await exists(path.join(cwd, "pyproject.toml"))) ||
    (await exists(path.join(cwd, "setup.cfg"))) ||
    (await exists(path.join(cwd, "requirements.txt")));
  if (python) {
    return {
      status: "configured",
      kind: "python",
      command: "PYTHONPATH=.python python3 -m pytest -q",
      packageManager: "pytest",
    };
  }

  return {
    status: "not_configured",
    reason: "В package.json нет scripts.test, а pytest-конфигурации и каталога tests нет. Добавьте тестовый скрипт или тесты; инструмент не устанавливает пакеты и не угадывает раннер.",
  };
}

/** Extract a short, useful failure list from TAP, Jest/Vitest and pytest output. */
export function summarizeTestOutput(stdout: string, stderr: string): { summary: string; failures: string[]; failureDetails: TestFailureDetail[] } {
  const text = stdout + "\n" + stderr;
  const lines = text.split("\n");
  const failures = new Set<string>();
  const details = new Map<string, TestFailureDetail>();
  const add = (name: string, message?: string) => {
    const cleanName = name.trim().slice(0, 200);
    if (!cleanName) return;
    failures.add(cleanName);
    if (!details.has(cleanName)) details.set(cleanName, { name: cleanName, ...(message?.trim() ? { message: message.trim().slice(0, 240) } : {}) });
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const tap = line.match(/^\s*not ok\s+\d+\s+-\s+(.+)$/);
    if (tap) {
      let message: string | undefined;
      for (let next = index + 1; next < Math.min(lines.length, index + 14); next++) {
        const candidate = lines[next];
        const detail = candidate.match(/^\s*(?:error|message):\s*(.+)$/i);
        if (detail) message = detail[1].replace(/^\|-?\s*/, "");
        if (/^\s*\.\.\.\s*$/.test(candidate) && message) break;
      }
      add(tap[1], message);
      continue;
    }
    const jest = line.match(/^\s*FAIL\s+(.+)$/);
    if (jest) add(jest[1]);
    const marker = line.match(/^\s*●\s+(.+)$/);
    if (marker) {
      let message: string | undefined;
      for (let next = index + 1; next < Math.min(lines.length, index + 8); next++) {
        const candidate = lines[next].trim();
        if (!candidate || candidate.startsWith("●")) continue;
        message = candidate;
        break;
      }
      add(marker[1], message);
    }
    const pytest = line.match(/^\s*FAILED\s+([^ ]+)(?:\s+-\s+(.+))?$/);
    if (pytest) add(pytest[1], pytest[2]);
  }
  const failedCount = text.match(/(?:# fail\s+(\d+)|(\d+)\s+failed|(\d+)\s+failing)/i);
  const passedCount = text.match(/(?:# pass\s+(\d+)|(\d+)\s+passed)/i);
  const failed = failedCount ? Number(failedCount[1] ?? failedCount[2] ?? failedCount[3] ?? 0) : failures.size;
  const passed = passedCount ? Number(passedCount[1] ?? passedCount[2] ?? 0) : undefined;
  const summary = failed
    ? "провалено: " + failed + (passed === undefined ? "" : ", прошло: " + passed)
    : passed !== undefined
      ? "прошло: " + passed
      : failures.size
        ? "провалено: " + failures.size
        : "тесты завершились без распознанной сводки";
  return { summary, failures: [...failures].slice(0, 20), failureDetails: [...details.values()].slice(0, 20) };
}

function tail(text: string) {
  return text.length <= MAX_OUTPUT_CHARS ? text : "…[начало вывода сокращено]\n" + text.slice(-MAX_OUTPUT_CHARS);
}

/**
 * `git status --porcelain=v1 -z` — NUL-разделённый список. Для rename/copy после нового пути
 * идёт старый; его нужно пропустить, иначе affected-граф увидит несуществующий файл. Пути не
 * нормализуются и не склеиваются: git уже отдал их относительно корня, где запущена команда.
 */
export function parseGitStatusPaths(output: string): string[] {
  const tokens = output.split("\0");
  const paths: string[] = [];
  for (let index = 0; index < tokens.length && paths.length < CHANGED_FILE_LIMIT; index++) {
    const entry = tokens[index];
    if (!entry || entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const target = entry.slice(3).trim();
    if (!target) continue;
    paths.push(target);
    // В porcelain -z за переименованием/копированием идёт исходный путь отдельным токеном.
    if (status.includes("R") || status.includes("C")) index++;
  }
  return [...new Set(paths)];
}

/**
 * Один небольшой `git status` перед sandbox-прогоном. Если git недоступен или каталог не
 * репозиторий, возвращаем причину: запускать полный suite вслепую нельзя.
 */
async function gitChangedFiles(
  sandbox: Parameters<typeof runInSandbox>[0],
  root: string,
): Promise<{ files: string[]; reason?: string }> {
  try {
    const result = await runInSandbox(
      sandbox,
      "git status --porcelain=v1 -z --untracked-files=all",
      root,
      { maskSecretEnvFiles: true, timeoutMs: GIT_STATUS_TIMEOUT_MS },
    );
    if (!result.ok) {
      return { files: [], reason: "git status не сработал: " + (result.stderr.trim() || "нет изменённых файлов") };
    }
    return { files: parseGitStatusPaths(result.stdout) };
  } catch (error) {
    return { files: [], reason: "git status не сработал: " + (error instanceof Error ? error.message : String(error)) };
  }
}

/** Аргументы ограничения параллельности для известных Node-раннеров. */
export function sandboxConcurrencyArgs(detected: Extract<DetectedTestCommand, { status: "configured" }>): string[] {
  if (detected.kind !== "node") return [];
  const script = detected.testScript ?? "";
  if (/\bvitest\b/i.test(script) || /\bjest\b/i.test(script)) return ["--maxWorkers=1"];
  if (/\b(?:node|tsx)\s+--test\b/i.test(script)) return ["--test-concurrency=1"];
  return [];
}

/** POSIX shell quoting for a project-relative path; paths can contain spaces and quotes. */
export function shellQuote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export type ScopedTestCommand = {
  command: string;
  scope: "affected" | "full";
  reason?: string;
};

export type TestFailureDetail = { name: string; message?: string };

export type TestRunResult = {
  ok: boolean;
  status: "passed" | "failed" | "timeout";
  command: string;
  packageManager: string;
  testScript?: string;
  kind: "node" | "python";
  durationMs: number;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  summary: string;
  failures: string[];
  failureDetails: TestFailureDetail[];
  stdout: string;
  stderr: string;
  hint?: string;
};

/**
 * One test run, isolated from the sandbox so the result mapping can be tested with a fake
 * runner. The tool still owns sandbox selection, cwd validation and env masking.
 */
export async function runDeclaredTests(params: {
  detected: Extract<DetectedTestCommand, { status: "configured" }>;
  command: string;
  timeoutMs: number;
  run: (command: string) => Promise<DockerCommandResult>;
}): Promise<TestRunResult> {
  const started = Date.now();
  const result = await params.run(params.command);
  const output = summarizeTestOutput(result.stdout, result.stderr);
  const timedOut = result.exitCode === 124 || (result.signal != null && /timed?\s*out|timeout/i.test(result.stdout + "\n" + result.stderr));
  const ok = commandSucceeded(result);
  return {
    ok,
    status: ok ? "passed" : timedOut ? "timeout" : "failed",
    command: params.command,
    packageManager: params.detected.packageManager,
    ...(params.detected.testScript ? { testScript: params.detected.testScript } : {}),
    kind: params.detected.kind,
    durationMs: Date.now() - started,
    exitCode: result.exitCode,
    signal: result.signal,
    summary: output.summary,
    failures: output.failures,
    failureDetails: output.failureDetails,
    stdout: tail(result.stdout),
    stderr: tail(result.stderr),
    ...(timedOut ? { hint: "Тесты не уложились в лимит. Увеличьте timeoutMs (до 300000) или запустите долгий набор через terminal.start." } : {}),
  };
}

/**
 * Append affected paths only when the declared script is a known runner that accepts test files.
 * An arbitrary script (`echo`, a custom orchestrator) gets the full run: guessing its arguments
 * would either do nothing or run the wrong subset while reporting success.
 */
export function scopedTestCommand(
  detected: Extract<DetectedTestCommand, { status: "configured" }>,
  tests: readonly string[],
  cwdRelative: string,
  fullRun = false,
  sandbox = false,
): ScopedTestCommand {
  if (fullRun) return { command: detected.command, scope: "full", reason: "изменена конфигурация проекта" };
  if (!tests.length) return { command: detected.command, scope: "full", reason: "affected tests не найдены; полный набор безопаснее" };
  if (tests.length > MAX_AFFECTED_TESTS) {
    return { command: detected.command, scope: "full", reason: "affected tests больше " + MAX_AFFECTED_TESTS + "; запускаю полный набор" };
  }
  if (detected.kind === "node" && !APPENDABLE_RUNNER.test(detected.testScript ?? "")) {
    return { command: detected.command, scope: "full", reason: "test script не является известным раннером; аргументы не добавляю" };
  }
  if (detected.kind === "node" && /\b(?:--watch|watch)\b/i.test(detected.testScript ?? "")) {
    return { command: detected.command, scope: "full", reason: "watch-режим не подходит для одноразовой проверки" };
  }

  const relative = tests.map(test => path.posix.relative(cwdRelative || ".", test));
  if (relative.some(test => test.startsWith("..") || path.posix.isAbsolute(test))) {
    return { command: detected.command, scope: "full", reason: "часть affected tests вне cwd; запускаю полный набор" };
  }
  const testArgs = relative.map(shellQuote).join(" ");
  const concurrencyArgs = sandbox ? sandboxConcurrencyArgs(detected) : [];
  const args = [...concurrencyArgs, testArgs].filter(Boolean).join(" ");
  const command = detected.kind === "python" ? detected.command + " " + args : detected.command + " -- " + args;
  if (command.length > MAX_AFFECTED_COMMAND_CHARS) {
    return { command: detected.command, scope: "full", reason: "команда с файлами слишком длинная; запускаю полный набор" };
  }
  return { command, scope: "affected" };
}

registerTool({
  name: "project.test",
  description:
    "Run the test command declared by the project, once, with a five-minute limit. Input: {cwd?:string,script?:string,changed?:string[],timeoutMs?:number}. " +
    "It reads package.json scripts.test (npm/pnpm/yarn/bun) or uses pytest when the project has a pytest config or tests directory. " +
    "When the package declares no scripts.test, pass `script` with the exact script name (for example `test:web`); only a name declared in package.json is accepted, never a raw command. " +
    "It never installs packages, never guesses a runner and never appends files to an arbitrary test script. " +
    "When `changed` is provided, the result also lists the existing tests affected through the import graph; `onlyAffected:true` runs only those paths for Vitest, Jest, node --test or pytest, and falls back to the full suite when that cannot be done safely. " +
    "`sandbox:true` is the low-memory mode: it takes changed paths from git status when `changed` is omitted, runs only affected tests with concurrency=1, and reports why it did not run instead of silently launching the full suite.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      cwd: { type: "string", description: "Каталог проекта или workspace-пакета; по умолчанию корень" },
      script: { type: "string", description: "Имя скрипта из package.json, если scripts.test нет (например test:web); не команда" },
      changed: {
        type: "array",
        maxItems: 50,
        items: { type: "string" },
        description: "Изменённые файлы для расчёта affected tests; команда всё равно запускает объявленный test script",
      },
      onlyAffected: { type: "boolean", description: "Запустить только affected tests, если раннер это безопасно поддерживает; иначе полный набор" },
      sandbox: { type: "boolean", description: "Режим маленькой песочницы: только affected-тесты, concurrency=1, без молчаливого полного suite" },
      timeoutMs: { type: "number", description: "Предел выполнения, от 1000 до 300000 мс; по умолчанию 300000" },
    },
  },
  execute: async (input, context) => {
    const value = (input ?? {}) as { cwd?: unknown; script?: unknown; changed?: unknown; onlyAffected?: unknown; sandbox?: unknown; timeoutMs?: unknown };
    const requestedScript = typeof value.script === "string" ? value.script.trim() : "";
    if (requestedScript && !SCRIPT_NAME.test(requestedScript)) {
      throw new Error(
        "project.test: script — это имя скрипта из package.json (буквы, цифры, ':', '.', '-', '_'), а не команда.",
      );
    }
    const sandbox = await getSandbox(context.projectId, context.userId);
    const requestedCwd = typeof value.cwd === "string" ? value.cwd : "";
    const cwd = await resolveInsideSandbox(sandbox.root, sandbox.root + "/" + requestedCwd);
    const detected = await detectTestCommand(sandbox.root, cwd, requestedScript);
    const sandboxMode = value.sandbox === true;
    let changed = Array.isArray(value.changed)
      ? value.changed.filter(item => typeof item === "string").map(item => item.trim()).filter(Boolean).slice(0, 50)
      : [];
    let sandboxReason: string | undefined;
    if (sandboxMode && !changed.length) {
      const git = await gitChangedFiles(sandbox, sandbox.root);
      changed = git.files;
      sandboxReason = git.reason;
    }
    const onlyAffected = value.onlyAffected === true || sandboxMode;
    if (onlyAffected && !changed.length) {
      if (sandboxMode) {
        return {
          ok: false,
          status: "not_run",
          sandbox: true,
          reason: sandboxReason ?? "sandbox-режим не нашёл изменённых файлов: запустите affected-тесты с явным changed или обычный project.test",
        };
      }
      throw new Error("project.test: onlyAffected требует changed — какие файлы изменены");
    }
    const affected = changed.length
      ? affectedTests(await getRepoIndex(sandbox.root, { useDiskCache: false }), changed)
      : undefined;

    if (detected.status === "not_configured") {
      return {
        ok: false,
        status: "not_configured",
        reason: detected.reason,
        ...(affected ? { affected } : {}),
      };
    }

    const timeoutMs = typeof value.timeoutMs === "number" && Number.isFinite(value.timeoutMs)
      ? Math.min(MAX_TIMEOUT_MS, Math.max(1_000, Math.round(value.timeoutMs)))
      : DEFAULT_TIMEOUT_MS;
    const cwdRelative = path.relative(sandbox.root, cwd).split(path.sep).join("/");
    const scoped: ScopedTestCommand = onlyAffected && affected
      ? scopedTestCommand(detected, affected.tests, cwdRelative, affected.fullRun, sandboxMode)
      : { command: detected.command, scope: "full" };
    if (sandboxMode && scoped.scope !== "affected") {
      return {
        ok: false,
        status: "not_run",
        sandbox: true,
        reason: scoped.reason ?? "sandbox-режим не смог безопасно выбрать affected-тесты; полный suite не запускаю",
        ...(affected ? { affected } : {}),
        changed,
      };
    }
    const run = await runDeclaredTests({
      detected,
      command: scoped.command,
      timeoutMs,
      run: command => runInSandbox(sandbox, command, cwd, {
        signal: context.signal,
        maskSecretEnvFiles: true,
        timeoutMs,
        env: { CI: "1" },
      }),
    });
    return {
      ...run,
      scope: scoped.scope,
      ...(scoped.reason ? { scopeReason: scoped.reason } : {}),
      ...(affected ? { affected } : {}),
      ...(sandboxMode ? { sandbox: true, changed } : {}),
    };
  },
});
