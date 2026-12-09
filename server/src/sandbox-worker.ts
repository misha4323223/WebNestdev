import type { DockerCommandResult } from "./sandbox/docker/types.js";
import { resolveSandboxHost, type SandboxRunOptions } from "./sandbox/host.js";
import { nodeId } from "./nodes/identity.js";
import { withSandboxSlot } from "./sandbox/sandbox-limiter.js";
import { commandMemoryMb } from "./sandbox/command-memory.js";
import { openProjectForSandbox } from "./sandbox/permissions.js";
import type { SandboxConfig } from "./sandbox-manager.js";
import { previewSecretMounts } from "./secrets/preview-secrets.js";
import { dependencyCacheEnabled, dependencyCacheMountArgs, ensureDependencyCache } from "./preview/dependency-cache.js";
import { ensureWorkspaceMountTargets } from "./sandbox/workspace-mounts.js";
export type CommandResult = DockerCommandResult;
// Existing callers import the option type from this module; keep that public surface stable.
export type { SandboxRunOptions } from "./sandbox/host.js";
/**
 * Every container command in the platform goes through here — the agent's `terminal.exec`,
 * `npm.install`, the git tools, the project terminal in the panel and the preview build — so
 * this is the single place where the host's container limit is enforced. A command that arrives
 * while the limit is reached waits for a place instead of starting another container.
 */
export async function runInSandbox(config:SandboxConfig,command:string,cwd:string,options:SandboxRunOptions={}):Promise<CommandResult>{
  // Каталог проекта перед командой открывается контейнеру заново: его мог создать от root
  // любой путь сервера (клон, распаковка архива, переключение ветки), а `npm run build`
  // создаёт `dist` рядом с файлами — и получает EACCES задолго до первой ошибки сборки.
  // Обход пропускает node_modules и .git, поэтому для обычного проекта это единицы миллисекунд.
  await openProjectForSandbox(config.root);
  // Точка монтирования кэша должна существовать до Docker. Если её нет, демон создаёт её от root
  // и передаёт контейнеру чужой inode: отсюда серия `EPERM chmod …/node_modules` и повторные
  // обходы прав на Gluster. Ошибка подготовки не отменяет команду — Docker справится сам, как раньше.
  if (dependencyCacheEnabled()) {
    await ensureWorkspaceMountTargets(config.root, ["node_modules"]).catch(error =>
      console.warn("[sandbox] точка монтирования node_modules не подготовлена: " + (error instanceof Error ? error.message : String(error))),
    );
  }
  // The project is pinned to a node. Resolve before taking a slot: a missing runner must not
  // queue work that can never execute, and there is deliberately no fallback to the API host.
  const host=await resolveSandboxHost(config.node||nodeId());
  // Локальный `node_modules` живёт на ноде выполнения, вне общего workspace. Каталог
  // создаётся здесь, до Docker: иначе демон создаст его от root, и uid 1000 не сможет
  // поставить в него ни один пакет.
  const cacheMounts = dependencyCacheMountArgs(config);
  if (cacheMounts.length) await ensureDependencyCache(host, config.projectId);
  const extraMounts = [...cacheMounts, ...(options.extraMounts ?? [])];
  // Потолок памяти этой команды: дешёвая команда занимает меньшую часть общего бюджета, сборка и
  // всё неизвестное — прежний размер. Резервация и `--memory` контейнера берут одно и то же число:
  // иначе бюджет считал бы не то, что реально выдано.
  const memoryMb = commandMemoryMb(command, config.memoryMb);
  const memoryOption = memoryMb === config.memoryMb ? {} : { memoryMb };
  // Ждать в очереди тоже надо с сигналом: иначе остановленный запуск ещё минуту держал бы
  // место, а потом всё равно стартовал контейнер ради немедленной отмены.
  if (!options.injectSecretEnvFile) {
    return withSandboxSlot(
      () => host.runCommand(config, command, cwd, { ...options, extraMounts, ...memoryOption }),
      { signal: options.signal, userId: config.userId, memoryMb },
    );
  }

  // Секреты сборки живут вне проекта: файл создаётся перед запуском и удаляется после него.
  // Если создание не удалось, команда не выполняется — сборка без секретов лучше, чем
  // сборка, которая молча получила пустой ключ и записала его в артефакт.
  const injection = await previewSecretMounts(config);
  try {
    return await withSandboxSlot(
      () => host.runCommand(config, command, cwd, {
        ...options,
        extraMounts: [...extraMounts, ...injection.mounts],
        ...memoryOption,
      }),
      { signal: options.signal, userId: config.userId, memoryMb },
    );
  } finally {
    await injection.cleanup();
  }
}
