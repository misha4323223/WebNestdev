import path from "node:path";
import { nodeId } from "../nodes/identity.js";
import type { SandboxConfig } from "./sandbox-types.js";
import { isLocalWorkspace, localWorkspaceDir, workspaceMode } from "./workspace-mode.js";

/**
 * Образ, в котором выполняются команды агента, `npm install` и контейнер предпросмотра.
 *
 * Это не `-slim`, и причина одна: инструментам агента нужен `git`, а в slim-варианте его нет —
 * `git status` отвечал `/bin/sh: 1: git: not found` (код 127), и «Работа с Git» выглядела сломанной,
 * хотя платформа умеет работать с историей проекта. Полный образ Node собран на buildpack-deps: там
 * есть git, make и компилятор, поэтому ставится и нативный `npm install`, и зависимость из git-URL.
 *
 * Версия — 26: это действующий LTS и ровно та версия, на которой собран сам сервер
 * (`Dockerfile`, `server/Dockerfile`). Проекты объявляют `"engines": { "node": ">=24" }`, а npm 10
 * на Node 22 падал на большом дереве зависимостей с `Exit handler never called!`, оставляя
 * половину `node_modules` без `.bin`. Тег фиксированный, а не `node:latest`: `latest` молча
 * меняется вместе с реестром, и однажды «вчера работало» превращается в загадку.
 *
 * Значение живёт в одном месте: раньше `node:22-bookworm-slim` был вписан отдельно в песочницу,
 * предпросмотр, проверки и compose, и достаточно было поправить одно место, чтобы они разошлись.
 * Свой образ (в том числе slim с git) задаётся через `SANDBOX_IMAGE`.
 */
export const DEFAULT_SANDBOX_IMAGE="node:26-bookworm";

/**
 * Сколько ждём установку npm-зависимостей.
 *
 * Общий лимит команды (TOOL_COMMAND_TIMEOUT_MS, 120 с) — про команды агента: долгая команда
 * держит место контейнера и шаг. Установка — другое дело: дерево из нескольких сотен пакетов
 * (Vite, Playwright, Fastify) не укладывается в две минуты, и `npm install` умирал ровно на
 * таймауте, оставляя недособранный node_modules. Десять минут по умолчанию закрывают такие
 * проекты, а NPM_INSTALL_TIMEOUT_MS позволяет поднять предел до 30 минут.
 */
export function npmInstallTimeoutMs(){
  const value=Number(process.env.NPM_INSTALL_TIMEOUT_MS??600_000);
  return Number.isFinite(value)&&value>=30_000?Math.min(Math.round(value),30*60_000):600_000;
}

/** Образ песочницы из окружения; пустая строка — это «не задано», а не имя образа. */
export function sandboxImage(){
  return process.env.SANDBOX_IMAGE?.trim()||DEFAULT_SANDBOX_IMAGE;
}

/**
 * Рантайм контейнеров проекта. `docker` — обычный runc (поведение до этапа 2), `runsc` — gVisor.
 *
 * Значение читается при каждом запуске контейнера, а не один раз на импорте: тест может подменить
 * окружение. В production значение по умолчанию — runsc, а явный docker запрещён. Неизвестное
 * значение — ошибка, а не молчаливый возврат к runc: иначе опечатка в `.env` выглядела бы как
 * «gVisor включён», хотя контейнеры остались на общем ядре.
 */
export type SandboxRuntime="docker"|"runsc";
export function sandboxRuntime(
  setting:string|undefined=process.env.SANDBOX_RUNTIME,
  env:NodeJS.ProcessEnv=process.env,
):SandboxRuntime{
  const production=(env.NODE_ENV??"").trim().toLowerCase()==="production";
  const value=(setting??"").trim().toLowerCase();
  // В production gVisor — не опция, а условие запуска. Явный docker раньше молча оставлял
  // контейнеры на общем ядре; теперь это ошибка конфигурации, которую видно при старте.
  if(!value)return production?"runsc":"docker";
  if(value==="docker"){
    if(production)throw new Error("В production SANDBOX_RUNTIME=docker запрещён: нужен runsc (gVisor)");
    return "docker";
  }
  if(value==="runsc")return "runsc";
  throw new Error('SANDBOX_RUNTIME="'+value+'" не поддерживается: используйте docker или runsc');
}

/** Аргументы Docker CLI для выбранного рантайма; для обычного Docker их нет. */
export function sandboxRuntimeArgs():string[]{
  return sandboxRuntime()==="runsc"?["--runtime=runsc"]:[];
}

/** Строка для старта и health: какой рантайм реально выбран. */
export function describeSandboxRuntime(){
  const runtime=sandboxRuntime();
  return "рантайм контейнеров: "+runtime+(runtime==="runsc"?" (gVisor)":" (runc)");
}

const sharedSandboxRoot=path.resolve(process.env.WEBNESTDEV_SANDBOX_DIR??".webnestdev/sandboxes");
const localSandboxRoot=localWorkspaceDir();
/**
 * Один корень на процесс. В `shared` это прежний Gluster-каталог; в `local` — диск этой ноды.
 * Режим выбирается при старте и не переключается на лету: смена корня у работающего API означала
 * бы, что часть запросов уже пишет в другой каталог.
 */
const sandboxRoot=workspaceMode()==="local"?localSandboxRoot:sharedSandboxRoot;

/**
 * The same directory as the Docker daemon sees it. A `-v` path is resolved on the host, never
 * inside this process, so when the server itself runs in a container the two paths differ — and a
 * container that mounts the wrong one sees an empty `/workspace` while the file tools keep showing
 * the real files. `WEBNESTDEV_SANDBOX_HOST_DIR` is that host path; without it the directory is
 * taken to be mounted at the same place on both sides, which is the plain-host case.
 */
const sandboxHostRoot=workspaceMode()==="local"
  ? path.resolve(process.env.WEBNESTDEV_LOCAL_WORKSPACE_HOST_DIR??localSandboxRoot)
  : path.resolve(process.env.WEBNESTDEV_SANDBOX_HOST_DIR??process.env.WEBNESTDEV_SANDBOX_DIR??".webnestdev/sandboxes");

const localSandboxHostRoot=path.resolve(process.env.WEBNESTDEV_LOCAL_WORKSPACE_HOST_DIR??localSandboxRoot);
const sharedSandboxHostRoot=path.resolve(
  process.env.WEBNESTDEV_SANDBOX_HOST_DIR??process.env.WEBNESTDEV_SANDBOX_DIR??".webnestdev/sandboxes",
);

/** Корни одной раскладки: серверный путь и путь, который видит Docker на хосте. */
export function workspaceRoots(projectId:string){
  if(isLocalWorkspace(projectId)){
    return {serverDir:localSandboxRoot,hostDir:localSandboxHostRoot};
  }
  return {serverDir:sharedSandboxRoot,hostDir:sharedSandboxHostRoot};
}

/** The directory every project lives in — the path health reports free space for. */
export function sandboxRootDir(){return sandboxRoot}

/** Where the sandbox containers look for their projects: the source of every `-v`. */
export function sandboxHostRootDir(){return sandboxHostRoot}

export function sandboxRootPath(projectId:string){return path.join(workspaceRoots(projectId).serverDir,projectId)}

/**
 * The host path of one project directory, derived from the server path by swapping the root. One
 * setting keeps every container mount correct without teaching the callers about the two sides.
 */
export function hostPathFor(root:string,roots?:{serverDir:string;hostDir:string}){
  roots ??= workspaceRoots(path.basename(root));
  if(roots.hostDir===roots.serverDir)return root;
  const relative=path.relative(roots.serverDir,root);
  if(!relative)return roots.hostDir;
  if(relative.startsWith("..")||path.isAbsolute(relative))return root;
  return path.join(roots.hostDir,relative);
}

/** What a container mounts for a project: the host side of the directory, not the server side. */
export function workspaceMountSource(config:{root:string;hostRoot?:string}){return config.hostRoot??config.root}

/** The two paths in one line, for the startup log and `/api/health`. */
export function describeSandboxPaths(){
  const same=sandboxHostRoot===sandboxRoot;
  const mode=workspaceMode();
  return `каталог песочниц (${mode}): сервер ${sandboxRoot}`+(same?"":"; для docker — "+sandboxHostRoot);
}

/** Memory a project container normally receives; also the reservation used by node placement. */
export function sandboxMemoryMb(){
  const value=Number(process.env.SANDBOX_MEMORY_MB??1024);
  return Number.isFinite(value)&&value>0?value:1024;
}

/**
 * cgroup-родитель контейнеров команд и заданий (`--cgroup-parent`).
 *
 * Зачем: бюджет памяти (`memory-budget.ts`) решает, сколько контейнеров запускать, но не может
 * остановить уже запущенный: замер идёт раз в пять секунд, и между замерами сборка занимает свой
 * потолок. Если сумма потолков больше памяти хоста, OOM killer ядра выбирает жертву по всей
 * машине — и это может быть PostgreSQL. Slice с `MemoryMax` ограничивает все контейнеры песочниц
 * вместе: при упоре в потолок жертва всегда внутри slice, то есть sandbox-контейнер.
 *
 * Значение пустое — поведение прежнее (контейнер в cgroup демона); так живут разработка и старые
 * узлы. Формат проверяется здесь, а не только в политиках: опечатка должна падать на старте, а не
 * превращаться в контейнер вне потолка.
 */
export function sandboxCgroupParent(){
  const value=(process.env.SANDBOX_CGROUP_PARENT??"").trim();
  if(!value)return "";
  if(!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}\.slice$/.test(value)){
    throw new Error('SANDBOX_CGROUP_PARENT="'+value+'" должен быть именем systemd-slice, например webnestdev-sandbox.slice');
  }
  return value;
}

/**
 * Сколько свободного диска резервировать под один локальный workspace. Используется только в
 * `WEBNESTDEV_WORKSPACE_MODE=local`: в shared-режиме диск общий, и это число ничего не решает.
 */
export function workspaceDiskMb(){
  const value=Number(process.env.WEBNESTDEV_WORKSPACE_DISK_MB??1024);
  return Number.isFinite(value)&&value>0?value:1024;
}

export function buildSandboxConfig(projectId:string,root:string,node=nodeId(),userId?:string):SandboxConfig{
  return {
    projectId,
    root,
    hostRoot:hostPathFor(root),
    node,
    memoryMb:sandboxMemoryMb(),
    cpuLimit:Number(process.env.SANDBOX_CPU_LIMIT??1),
    timeoutMs:Number(process.env.TOOL_COMMAND_TIMEOUT_MS??120000),
    ...(userId?{userId}:{})
  };
}
