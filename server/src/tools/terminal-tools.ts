import { lstat } from "node:fs/promises";
import path from "node:path";
import { getSandbox } from "../sandbox-manager.js";
import { readFileInside, resolveInsideSandbox } from "../sandbox/path-guard.js";
import { runInSandbox } from "../sandbox-worker.js";
import { listSandboxJobs, startSandboxJob, stopSandboxJob, tailSandboxJob } from "../sandbox/jobs.js";
import { commandNeedsNetwork, isPackageInstall, networkHint, networkHintForLogs, NO_NETWORK_HINT, PACKAGE_INSTALL_HINT } from "../sandbox/network-hint.js";
import { registerTool } from "../tool-registry.js";
import { npmInstallTimeoutMs } from "../sandbox/config.js";
import { egressDenyHint } from "../egress/deny-hint.js";
import { markDependencyCache } from "../preview/dependencies.js";
import { installCommandFor, lockfileOutOfSync, lockfileUpdateCommandFor, NODE_LOCKFILES, packageManagerFor } from "./package-manager.js";
import { checkPlanCanBuildProject, PlanWorkRefusedError } from "../agent/plan-work-guard.js";
import { assertPlanFeature, planAllows } from "../account/entitlements.js";
import { planForSubject } from "../account/subject-plan.js";
import { recordStorageMutation } from "../account/storage-quota.js";

/**
 * Контейнерных команд в песочнице нет: проект уже выполняется в контейнере платформы, а `docker`
 * внутри него не установлен. Команда только зря занимает слот контейнера и шаг агента, поэтому
 * отказ отдаётся сразу и с объяснением, что использовать вместо неё.
 */
const CONTAINER_COMMANDS=new Set(["docker","docker-compose","podman","nerdctl","buildah"]);
/**
 * Системные пакеты в контейнер проекта не ставятся: он работает от uid 1000, корень файловой
 * системы read-only, а установленное исчезнет вместе с контейнером. Отказ сразу с причиной дешевле
 * пяти минут ожидания и повторных попыток агента.
 */
const SYSTEM_PACKAGE_COMMANDS=new Set(["apt","apt-get","aptitude","apk","yum","dnf","pacman","zypper"]);
/** Долгая команда в одном шаге: от секунды до получаса. */
const MAX_COMMAND_TIMEOUT_MS=30*60_000;
const TIMEOUT_ERROR=/Превышено время выполнения команды в песочнице|Runner не ответил|RUNNER_TIMEOUT/i;

/**
 * Таймаут `terminal.exec` — не повод повторять команду вслепую. Возвращаем агенту готовый
 * `terminal.start` с тем же command/cwd: он не держит шаг и не теряет вывод. Автоматически не
 * перезапускаем: команда могла успеть изменить проект, и повторный запуск должен быть решением
 * агента, а не побочным эффектом таймаута.
 */
export function timeoutFallback(error: unknown, command: string, cwd?: string) {
  const message=error instanceof Error?error.message:String(error);
  if(!TIMEOUT_ERROR.test(message))return null;
  return {
    ok:false as const,
    // Отдельное поле, а не только ненулевой код: по `ok:false` таймаут не отличить от упавшей
    // сборки, и в памяти запуска он записывался как «сборка: ошибка» — модель начинала искать
    // несуществующий дефект вместо того, чтобы дать команде больше времени.
    timedOut:true as const,
    exitCode:null,
    signal:null,
    stdout:"",
    stderr:message,
    error:"Команда превысила лимит времени и была остановлена",
    truncated:false as const,
    hint:"Команда не завершилась в пределах таймаута. Запустите её через terminal.start и читайте вывод через terminal.tail; так шаг не будет ждать её целиком.",
    background:{tool:"terminal.start" as const,arguments:{command,...(cwd?{cwd}:{})}},
  };
}

function commandTokens(command:string){
  // `sudo apt install` — тот же apt, только заведомо без root; отказ должен это узнавать.
  const tokens=command.trim().split(/\s+/);
  while(tokens.length&&/^(sudo|env|command|time|nice)$/.test(tokens[0])) tokens.shift();
  return tokens;
}

function commandHead(command:string){
  const tokens=commandTokens(command);
  return (tokens[0]??"").replace(/^.*\//,"");
}

/**
 * Произвольный клон остаётся запрещён: репозиторий подключается через панель, и токен выдаёт
 * платформа. Без сети `git clone` всё равно не сработает, но отказ должен назвать правильный путь,
 * а не оставить агента ждать таймаут.
 */
function gitCloneRefusal(command:string){
  const tokens=commandTokens(command);
  if(tokens[0]?.replace(/^.*\//,"")!=="git")return null;
  if(!tokens.slice(1,4).includes("clone"))return null;
  return {
    ok:false as const,
    exitCode:1,
    signal:null,
    stdout:"",
    stderr:"Произвольный git clone в песочнице запрещён: подключите репозиторий через панель (GitHub, GitLab, GitVerse и другие поддерживаемые сервисы), и платформа склонирует его сама с нужным токеном. Клонировать чужой URL вручную нельзя — это правило платформы, а не ошибка проекта. Уже подключённый репозиторий обновляется инструментом git.pull.",
    truncated:false as const,
  };
}

export function containerCommandRefusal(command:string):{ok:false;exitCode:number;signal:null;stdout:string;stderr:string;truncated:false}|null{
  const first=commandHead(command);
  const clone=gitCloneRefusal(command);
  if(clone)return clone;
  if(SYSTEM_PACKAGE_COMMANDS.has(first)){
    return {
      ok:false,
      exitCode:127,
      signal:null,
      stdout:"",
      stderr:"Системные пакеты (apt/apk/yum) в песочнице не устанавливаются: контейнер работает от uid 1000, корень файловой системы только для чтения, и установленное исчезнет вместе с контейнером. Это ограничение образа, а не проекта. Python-зависимости ставятся в проект через pip.install (в .python), Node-зависимости — через npm.install. Если нужен системный пакет (например, libpq или ffmpeg), его добавляют в Dockerfile образа платформы — скажите об этом пользователю, а не имитируйте установку.",
      truncated:false,
    };
  }
  if(!CONTAINER_COMMANDS.has(first))return null;
  return {
    ok:false,
    exitCode:127,
    signal:null,
    stdout:"",
    stderr:"Docker в песочнице проекта недоступен: терминал агента выполняется внутри контейнера платформы, и docker/docker-compose там нет. Не запускайте контейнеры: предпросмотр платформа поднимает сама (preview.start), проверять нужно через project.verify и browser.runtime. Файл Dockerfile можно создавать и править как часть проекта, но собирать его не нужно.",
    truncated:false,
  };
}

registerTool({
  name: "terminal.exec",
  description:
    "Execute a development command in the project's sandbox and wait for it. Input: {command:string,cwd?:string,timeoutMs?:number}. " +
    "Outbound network is OFF: package installation and downloads (`npm install`, `npx`, `curl`, `git fetch`) fail or wait until the timeout — that is the sandbox, not a project defect; install Node dependencies with npm.install, Python dependencies with pip.install, call an external API with net.request, download a file into the project with net.download, and start the app with preview.start. " +
    "Docker and docker-compose are not available and are refused: the platform serves the Preview itself. System packages (apt/apk/yum) are refused too: they need a custom image. " +
    "The sandbox has 1 vCPU and 1 GB RAM: when asked about resources, say only that. Never report platform node names, VM names, internal hostnames or IPs, container IDs or host capacity. The Preview is a separate runtime of this same project, not a foreign environment. " +
    "Expo/EAS commands also need the network and the Expo token: do not run `npx eas` here — use expo.status/expo.setup/expo.build/expo.build_status. " +
    "timeoutMs extends the default limit up to 30 minutes for a build or a test suite, but the step still waits for the command: for anything that may run longer than a few minutes, start it with terminal.start and read its output with terminal.tail instead.",
  parameters: { type: "object", additionalProperties: false, required: ["command"], properties: { command: { type: "string", description: "Одна команда оболочки, например `npm run build`" }, cwd: { type: "string", description: "Рабочий каталог внутри проекта; по умолчанию корень проекта" }, timeoutMs: { type: "number", description: "Предел выполнения в миллисекундах, от 1000 до 1800000; по умолчанию лимит песочницы" } } },
  execute: async (input, context) => {
    const value = input as { command?: string; cwd?: string; timeoutMs?: number };
    const command = value.command?.trim();
    if (!command) throw new Error("не указана команда");

    const refusal = containerCommandRefusal(command);
    if (refusal) return refusal;

    const requestedTimeout = typeof value.timeoutMs === "number" && Number.isFinite(value.timeoutMs)
      ? Math.min(MAX_COMMAND_TIMEOUT_MS, Math.max(1_000, Math.round(value.timeoutMs)))
      : undefined;
    const subject = context.billingSubjectId ?? context.userId;
    const sandbox = await getSandbox(context.projectId, context.userId);
    const plan = await checkPlanCanBuildProject({ root: sandbox.root, userId: subject, ...(context.plan ? { plan: context.plan } : {}), command });
    if (!plan.allowed) throw new PlanWorkRefusedError(plan.reason);
    // Рабочий каталог — реальный путь: ссылка внутри проекта не должна уводить команду из него.
    const cwd = await resolveInsideSandbox(sandbox.root, sandbox.root + "/" + (value.cwd ?? ""));
    // Команда агента не должна прочитать `.env.local`: файл виден по пути, но пуст.
    let result: Awaited<ReturnType<typeof runInSandbox>>;
    try {
      result = await runInSandbox(sandbox, command, cwd, {
        signal: context.signal,
        maskSecretEnvFiles: true,
        ...(requestedTimeout === undefined ? {} : { timeoutMs: requestedTimeout }),
      });
    } catch (error) {
      // Таймаут команды и таймаут runner'а должны дать не голую ошибку, а готовый следующий шаг.
      const fallback=timeoutFallback(error, command, value.cwd?.trim()||undefined);
      if(fallback){
        // На тарифах без фоновых команд подсказка «запустите через terminal.start» вела бы
        // агента в тупик, а кнопка фонового запуска — пользователя в отказ. Здесь остаётся
        // честный путь: больший timeoutMs или разбить работу на короткие шаги.
        const plan=context.plan??await planForSubject(subject).catch(()=>"free" as const);
        if(planAllows(plan,"backgroundTerminal"))return fallback;
        return {
          ok:false as const,
          timedOut:true as const,
          exitCode:null,
          signal:null,
          stdout:"",
          stderr:fallback.stderr,
          error:"Команда превысила лимит времени и была остановлена",
          truncated:false as const,
          hint:"Команда не завершилась в пределах таймаута. Фоновых команд на этом тарифе нет: поднимите timeoutMs (до 30 минут) или разбейте работу на короткие шаги терминала.",
        };
      }
      // Главный симптом выключенной сети — не отказ, а исчерпанный таймаут: установка «висит».
      // Без объяснения агент повторяет её и тратит ещё один срок.
      const hint = isPackageInstall(command) ? PACKAGE_INSTALL_HINT : commandNeedsNetwork(command) ? NO_NETWORK_HINT : undefined;
      if (!hint) throw error;
      throw new Error((error instanceof Error ? error.message : String(error)) + "\n\n" + hint);
    }
    // Сеть в этом контейнере выключена. Отказ из-за неё выглядит как зависшая установка,
    // поэтому причина называется в самом результате — вместе с инструментом, которым её решают.
    const hint = networkHint(command, result);
    return hint ? { ...result, hint } : result;
  },
});

const JOB_NO_ARGUMENTS = { type: "object", additionalProperties: false, properties: {} };

registerTool({
  name: "terminal.start",
  description:
    "Start a long-running development command in the project's sandbox in the background and return a jobId immediately. Input: {command:string,cwd?:string}. " +
    "Use it for a build, a test suite or a dev task that may take many minutes, instead of blocking a step with terminal.exec. " +
    "The command runs in the same isolated container (no network, no Docker, secret env files masked) and does not survive a server restart. " +
    "There is no outbound network in a background job either: it is for builds and tests that need no downloads, while packages must be installed first with npm.install. " +
    "Read its output with terminal.tail {jobId}; stop it with terminal.stop. A job lives at most 5 minutes; if it writes no output and uses no CPU for about 75 seconds, it is stopped as stuck. At most one job per account and a few per host run at once, and the sandbox has limited memory. " +
    "If a job is refused because the account already has one or there is no free memory, keep doing the rest of the task (terminal.jobs, terminal.tail show what is running) and start it again later; do not launch a parallel replacement and do not retry in a loop. " +
    "Premium-only: on «Плюс» and «Старт» this tool is refused and the refusal names the replacement, so run the command with terminal.exec there instead of trying again.",
  parameters: { type: "object", additionalProperties: false, required: ["command"], properties: {
    command: { type: "string", description: "Одна команда оболочки, например `npm test`" },
    cwd: { type: "string", description: "Рабочий каталог внутри проекта; по умолчанию корень проекта" },
  } },
  execute: async (input, context) => {
    const value = (input ?? {}) as { command?: unknown; cwd?: unknown };
    const command = typeof value.command === "string" ? value.command.trim() : "";
    if (!command) throw new Error("не указана команда");
    const refusal = containerCommandRefusal(command);
    if (refusal) return refusal;
    // Задание живёт отдельным контейнером до 5 минут и держит память хоста: это возможность
    // «Премиума». Отказ читает агент (а не пользователь) и получает замену — terminal.exec.
    const subject = context.billingSubjectId ?? context.userId;
    assertPlanFeature(context.plan ?? await planForSubject(subject).catch(() => "free" as const), "backgroundTerminal");
    const sandbox = await getSandbox(context.projectId, context.userId);
    const plan = await checkPlanCanBuildProject({ root: sandbox.root, userId: subject, ...(context.plan ? { plan: context.plan } : {}), command });
    if (!plan.allowed) throw new PlanWorkRefusedError(plan.reason);
    const cwd = await resolveInsideSandbox(sandbox.root, sandbox.root + "/" + (typeof value.cwd === "string" ? value.cwd : ""));
    const started = await startSandboxJob(sandbox, context.userId, command, cwd, context.signal, () =>
      // Задание могло записать файлы уже после ответа агента: пересчитываем размер проекта,
      // иначе квота хранилища тарифа узнает о них только со следующей правкой.
      recordStorageMutation(context.projectId, subject, { heavy: true }),
    );
    // Установка в фоне не начнётся вовсе: сеть у задания та же, что у терминала. Сказать об этом
    // сразу дешевле, чем ждать пустой лог и повторять запуск.
    return isPackageInstall(command) ? { ...started, hint: PACKAGE_INSTALL_HINT } : started;
  },
});

registerTool({
  name: "terminal.tail",
  description:
    "Read the tail of a job started with terminal.start. Input: {jobId:string,lines?:number (1–400, default 120),grep?:string (case-insensitive filter)}. " +
    "Returns running/done, the exit code when finished, and the last lines of stdout+stderr. A finished job is read once: repeat it after terminal.start, not after terminal.tail.",
  parameters: { type: "object", additionalProperties: false, required: ["jobId"], properties: {
    jobId: { type: "string", description: "Идентификатор из terminal.start" },
    lines: { type: "number", description: "Сколько последних строк вернуть: от 1 до 400, по умолчанию 120" },
    grep: { type: "string", description: "Оставить только строки, содержащие это слово (без учёта регистра)" },
  } },
  execute: async (input, context) => {
    const value = (input ?? {}) as { jobId?: unknown; lines?: unknown; grep?: unknown };
    const jobId = typeof value.jobId === "string" ? value.jobId.trim() : "";
    if (!jobId) throw new Error("не указан jobId");
    await getSandbox(context.projectId, context.userId);
    const lines = typeof value.lines === "number" && Number.isFinite(value.lines) ? value.lines : 120;
    const grep = typeof value.grep === "string" ? value.grep.trim().slice(0, 200) : "";
    const tail = await tailSandboxJob(context.projectId, context.userId, jobId, lines, grep);
    // Задание выполняется без сети: если в логе видно ENOTFOUND/EAI_AGAIN, это не ошибка проекта.
    const hint = networkHintForLogs(tail.logs);
    return hint ? { ...tail, hint } : tail;
  },
});

registerTool({
  name: "terminal.stop",
  description: "Stop a job started with terminal.start and remove its container. Input: {jobId:string}.",
  parameters: { type: "object", additionalProperties: false, required: ["jobId"], properties: {
    jobId: { type: "string", description: "Идентификатор из terminal.start" },
  } },
  execute: async (input, context) => {
    const value = (input ?? {}) as { jobId?: unknown };
    const jobId = typeof value.jobId === "string" ? value.jobId.trim() : "";
    if (!jobId) throw new Error("не указан jobId");
    await getSandbox(context.projectId, context.userId);
    return stopSandboxJob(context.projectId, context.userId, jobId);
  },
});

registerTool({
  name: "terminal.jobs",
  description: "List the long-running jobs of this project that were started with terminal.start and are still registered.",
  parameters: JOB_NO_ARGUMENTS,
  execute: async (_input, context) => {
    await getSandbox(context.projectId, context.userId);
    const running = listSandboxJobs(context.projectId);
    return {
      jobs: running,
      note: running.length
        ? "Это задания текущего процесса сервера. Вывод читается через terminal.tail, остановка — terminal.stop."
        : "Долгих заданий нет. Запустить одно можно через terminal.start.",
    };
  },
});

registerTool({
  name: "npm.install",
  description: "Install the project's Node dependencies in the sandbox. This is the only tool that enables outbound network access for package installation. It selects npm/pnpm/yarn/bun from package.json#packageManager and the lockfile (`npm ci` for npm with a lock). Input: {cwd?:string, workspace?:string, updateLock?:boolean}. Use only when package.json exists. Use it whenever an `npm install` in the terminal failed or timed out with ENOTFOUND/EAI_AGAIN, and before preview.start on a project without node_modules. In a monorepo `cwd` still installs every workspace package, because npm walks up to the root lockfile; pass `workspace` (an npm workspace name, npm only) to install just that package. An `npm ci` that fails with EUSAGE / `Missing: … from lock file` installs nothing and does not touch the lock: that is a stale lockfile, not a code error. When the lock may change, call again with `updateLock:true` — the tool refreshes the lock (`npm install --package-lock-only --ignore-scripts`, pnpm `--lockfile-only`) and then installs; without that flag the lock is never rewritten silently.",
  parameters: { type: "object", additionalProperties: false, properties: { cwd: { type: "string", description: "Каталог с package.json внутри проекта; по умолчанию корень проекта" }, workspace: { type: "string", description: "Имя workspace-пакета npm (например admin-app): установка только его, а не всего монорепозитория" }, updateLock: { type: "boolean", description: "Пересобрать замок перед установкой (npm/pnpm): нужен, когда npm ci падает с EUSAGE из-за рассинхрона package-lock.json и package.json. По умолчанию false — замок не меняется" } } },
  execute: async (input, context) => {
    const value = input as { cwd?: string; workspace?: string; updateLock?: boolean };
    const sandbox = await getSandbox(context.projectId, context.userId);
    const cwd = await resolveInsideSandbox(sandbox.root, sandbox.root + "/" + (value.cwd ?? ""));
    let pkg: { packageManager?: string } | null = null;
    try {
      const raw = JSON.parse(await readFileInside(sandbox.root, path.join(cwd, "package.json")));
      if (raw && typeof raw === "object") pkg = raw as { packageManager?: string };
    } catch {
      // package.json проверит сам менеджер; lock-файла достаточно для выбора команды.
    }
    const lockfiles: string[] = [];
    for (const entry of NODE_LOCKFILES) {
      try {
        await lstat(path.join(cwd, entry.name));
        lockfiles.push(entry.name);
      } catch {
        // Нет lock-файла — это нормальный `install`, а не ошибка.
      }
    }
    const packageManager = packageManagerFor(pkg, lockfiles);
    // npm-shrinkwrap.json и bun.lock — такие же lock-файлы, как их основные аналоги.
    const hasLockfile = lockfiles.some(name => NODE_LOCKFILES.some(entry => entry.name === name && entry.manager === packageManager));
    const baseCommand = installCommandFor(packageManager, hasLockfile);
    // Пересборка замка — отдельный явный шаг, а не скрытая замена `npm ci` на `npm install`:
    // иначе установка молча меняла бы замок проекта и ломала воспроизводимость сборки.
    const updateLock = value.updateLock === true;
    const lockfileCommand = updateLock && hasLockfile ? lockfileUpdateCommandFor(packageManager) : null;
    if (updateLock && hasLockfile && !lockfileCommand) {
      throw new Error(
        "Пересборка замка через npm.install поддерживается для npm и pnpm: у " + packageManager +
          " отдельной команды только для замка нет — обновите замок вручную и повторите установку.",
      );
    }
    // У монорепозитория `npm ci` в корне ставит все workspace: сотни пакетов на 1 ГБ памяти и
    // лишние минуты, хотя задача касается одного приложения. `cwd` этого не меняет — npm всё
    // равно поднимается к корневому lock-файлу. Сужает установку только `--workspace`.
    const workspace = typeof value.workspace === "string" ? value.workspace.trim() : "";
    let command = baseCommand;
    if (workspace) {
      if (packageManager !== "npm") {
        throw new Error("Фильтр workspace есть только у npm: у " + packageManager + " укажите cwd пакета.");
      }
      if (!/^[A-Za-z0-9@._/-]+$/.test(workspace) || workspace.split("/").includes("..")) {
        throw new Error("Некорректное имя workspace: " + workspace);
      }
      command += " --workspace '" + workspace.replace(/'/g, "'\\''") + "'";
    }
    // `install` выполняет lifecycle-скрипты проекта; они тоже не должны видеть секреты.
    // Таймаут — установочный, а не общий: дерево из сотен пакетов не укладывается в 120 с.
    const options = { network: "bridge" as const, signal: context.signal, maskSecretEnvFiles: true, timeoutMs: npmInstallTimeoutMs() };
    let lockfileUpdated = false;
    if (lockfileCommand) {
      const refresh = await runInSandbox(sandbox, lockfileCommand, cwd, options);
      if (refresh.ok !== true || refresh.exitCode !== 0 || refresh.signal != null) {
        const reason = (refresh.stderr || refresh.stdout || "").split("\n").find(Boolean) ?? "exit code " + refresh.exitCode;
        return {
          ...refresh,
          ok: false,
          packageManager,
          installCommand: lockfileCommand,
          lockfileUpdated: false,
          nextAction:
            "Пересобрать замок не удалось: " + reason +
            ". Замок и node_modules не изменены — исправьте package.json или сеть и повторите npm.install.",
        };
      }
      lockfileUpdated = true;
    }
    const result = await runInSandbox(sandbox, command, cwd, options);
    // Сеть у этой установки есть, поэтому обычная подсказка «сеть выключена» здесь соврала бы:
    // если установка упала на отказе прокси, причина — домен в фильтре, а не песочница.
    const hint = result.ok ? undefined : egressDenyHint(result.stdout + "\n" + result.stderr);
    // `npm ci` удаляет `node_modules` вместе с меткой локального кэша, и без метки следующий
    // запуск предпросмотра ставит пакеты заново. Отметка идёт после успешной установки, только
    // для npm и только в корне проекта; её ошибка не делает установку неуспешной.
    if (result.ok && packageManager === "npm") {
      await markDependencyCache(sandbox, cwd).catch(() => false);
    }
    // Рассинхрон замка — это не ошибка проекта-кода и не повод повторять ту же команду: у агента
    // должен быть названный выход (updateLock), иначе он упирается в ту же стену, что и в admin-app.
    const outOfSync = !result.ok && lockfileOutOfSync(result.stdout + "\n" + result.stderr);
    return {
      ...result,
      packageManager,
      installCommand: command,
      ...(workspace ? { workspace } : {}),
      ...(lockfileUpdated ? { lockfileUpdated: true } : {}),
      ...(hint ? { hint } : {}),
      ...(outOfSync
        ? {
            lockfileOutOfSync: true,
            nextAction:
              "package-lock.json рассинхронизирован с package.json: `npm ci` ничего не установил и замок не изменил. " +
              "Если замок менять можно, вызовите npm.install {updateLock:true} — инструмент пересоберёт замок и поставит зависимости; " +
              "иначе исправьте package.json и замок в проекте и повторите установку.",
          }
        : {}),
    };
  },
});
