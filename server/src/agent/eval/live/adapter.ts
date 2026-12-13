/**
 * Live eval adapter: runs the real agent, in a real sandbox, against a real model.
 *
 * The harness deliberately has no shortcut for the model call or the tools. Each task gets a fresh
 * project whose directory is filled from a fixture; `AgentRuntime` then works exactly as it does for
 * a user (same prompt assembly, same tool catalog, same verification cycle); finally the task's
 * `verify` commands and the hidden check decide `ok`. A fake adapter would produce a green report
 * that says nothing about the product, which `docs/AI_EVAL.md` forbids.
 *
 * Cleanup is part of the measurement: a temporary project, its preview and its directory are
 * removed after every task so a suite leaves no workspaces behind.
 */
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PlanId } from "../../../account/plans.js";
import { getRunUsage } from "../../../account/usage-store.js";
import { AgentRuntime } from "../../../agent-runtime.js";
import { stopPreview } from "../../../preview-manager.js";
import { createConversation, createProject, deleteProject, listProjects } from "../../../project-store.js";
import { getSandbox } from "../../../sandbox-manager.js";
import { nodeId } from "../../../nodes/identity.js";
import { costRubForUsage, evalTokenPrices } from "../model-cost.js";
import { runInSandbox } from "../../../sandbox-worker.js";
import { resolvePendingQuestion } from "../../../questions/pending-questions.js";
import type { AgentEvent, AgentMode, AgentRunRequest, ChatMessage } from "../../../types.js";
import type { SandboxConfig } from "../../../sandbox/sandbox-types.js";
import type { EventSink } from "../../types.js";
import type { EvalAdapter, EvalObservation, EvalTask } from "../types.js";
import { summarizeToolCalls } from "../tool-usage.js";
import type { EvalReadCall } from "../rereads.js";
import { readPathOf, summarizeReads } from "../rereads.js";
import { CHECK_FILE, EVAL_CHECKS } from "./checks.js";
import { fixtureForRepo } from "./fixtures/index.js";
import { materializeFixture } from "./materialize.js";
import type { EvalFixture } from "./fixtures/types.js";

/**
 * Копирует настоящий проект аккаунта в новую песочницу. Проект и eval-задача живут на одной ноде
 * (иначе песочница недоступна), поэтому копирование идёт файлами, без сети.
 */
async function copyExistingProject(name: string, userId: string, targetRoot: string) {
  const projects = await listProjects(userId);
  const source = projects.find(project => project.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (!source) throw new Error("проект не найден: " + name);
  const sandbox = await getSandbox(source.id, source.userId);
  // Копируем только документацию и скрипты проверки: полный репозиторий весит мегабайты и
  // раздувает контекст агента, из-за чего задача не успевает дойти до правки.
  const skip = /(?:^|\/)(node_modules|\.git|dist|\.next|coverage)(?:\/|$)/;
  const keep = (rel: string) => {
    if (!rel) return true;
    if (rel === "docs" || rel === "scripts") return true;
    if (rel === "README.md" || rel === "AGENTS.md" || rel === "package.json") return true;
    if (rel.startsWith("docs" + path.sep) && rel.endsWith(".md")) return true;
    return rel.startsWith("scripts" + path.sep) && /\.(mjs|js)$/.test(rel);
  };
  await cp(sandbox.root, targetRoot, {
    recursive: true,
    force: true,
    filter: file => {
      const rel = path.relative(sandbox.root, file);
      return !skip.test(rel) && keep(rel);
    },
  });
}

/** Возвращает исходные тесты фикстуры на место: их нельзя ослабить правкой проекта. */
async function restoreOriginalTests(root: string, fixture: EvalFixture) {
  for (const [file, content] of Object.entries(fixture.files)) {
    if (!file.startsWith("tests/")) continue;
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
}


/** Tools whose input names a file the agent changed; only these count toward `filesChanged`. */
const PATH_MUTATIONS = new Set(["fs.write", "fs.edit", "fs.delete", "fs.rename"]);

export type LiveCommandResult = {
  code: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
};

export type LiveUsage = {
  input: number;
  output: number;
  cached: number;
  estimated: boolean;
};

/** Everything the adapter touches outside its own logic; injectable so tests need no database. */
export type LiveAdapterDeps = {
  createProject(name: string, userId: string): Promise<{ id: string }>;
  createConversation(projectId: string, title: string): Promise<{ id: string }>;
  getSandbox(projectId: string, userId: string): Promise<SandboxConfig>;
  runAgent(request: AgentRunRequest, emit: EventSink, signal?: AbortSignal): Promise<void>;
  runCommand(
    config: SandboxConfig,
    command: string,
    cwd: string,
    options: { timeoutMs: number; signal?: AbortSignal },
  ): Promise<LiveCommandResult>;
  stopPreview(projectId: string): Promise<unknown>;
  deleteProject(projectId: string, userId: string): Promise<boolean>;
  getRunUsage(userId: string, runId: string): Promise<LiveUsage | null>;
  /** Ответ на вопрос панели: без него запуск ждёт человека до таймаута. */
  resolveQuestion(requestId: string, selected: string[]): boolean;
};

export type LiveAdapterOptions = {
  /** Owner of the temporary projects. Runs are recorded in that account's usage, as in production. */
  userId: string;
  plan: PlanId;
  mode?: AgentMode;
  /** Keep the temporary projects for inspection; off by default so a suite leaves no workspaces. */
  keepProjects?: boolean;
  /** Per-command ceiling for verification, in milliseconds. */
  commandTimeoutMs?: number;
  /**
   * Модель каталога платформы (`nestdev`, `mini`, `max`, `nestdev-air`). Без неё запуск идёт с
   * роутером и основной моделью, как у обычного пользователя. Нужно для прогонов на Mini и Max:
   * иначе eval всегда меряет только основную модель.
   */
  model?: string;
  /**
   * Как отвечать на `question.ask`. В eval человека нет: по умолчанию выбирается первый вариант,
   * как «разумный дефолт» из инструкции самого инструмента, а ход считается вмешательством.
   * `false` оставляет вопрос без ответа — тогда задача упрётся в таймаут, что и измеряется.
   */
  autoAnswer?: boolean;
  answerQuestion?: (event: { question: string; options: { label: string }[] }) => string[] | undefined;
  deps?: Partial<LiveAdapterDeps>;
};

const DEFAULT_COMMAND_TIMEOUT_MS = 2 * 60 * 1000;
const MAX_ERROR_CHARS = 400;

function defaultDeps(): LiveAdapterDeps {
  const runtime = new AgentRuntime();
  return {
    // Проект закрепляется за нодой, на которой идёт eval: агент, песочница и проверка живут в
    // этом же процессе. Иначе проект может уехать на соседнюю ноду, и задача упадёт не по вине
    // агента.
    createProject: (name, userId) => createProject(name, undefined, userId, { node: nodeId() }),
    createConversation: (projectId, title) => createConversation(projectId, title),
    getSandbox: (projectId, userId) => getSandbox(projectId, userId),
    runAgent: (request, emit, signal) => runtime.run(request, emit, signal),
    runCommand: async (config, command, cwd, options) => {
      const result = await runInSandbox(config, command, cwd, {
        timeoutMs: options.timeoutMs,
        ...(options.signal ? { signal: options.signal } : {}),
      });
      // The sandbox reports `ok`/`exitCode` separately; the eval speaks one `code`, where anything
      // short of a clean exit (including a killed container) is a failure.
      return {
        code: result.ok && result.exitCode === 0 && result.signal === null ? 0 : result.exitCode ?? 1,
        stdout: result.stdout,
        stderr: result.stderr,
      };
    },
    stopPreview: projectId => stopPreview(projectId),
    deleteProject: (projectId, userId) => deleteProject(projectId, userId),
    resolveQuestion: (requestId, selected) => resolvePendingQuestion(requestId, { ok: true, selected }),
    getRunUsage: async (userId, runId) => {
      const usage = await getRunUsage(userId, runId);
      return usage
        ? {
          input: usage.promptTokens,
          output: usage.completionTokens,
          cached: usage.cachedPromptTokens,
          estimated: usage.estimated,
        }
        : null;
    },
  };
}

function clip(text: string): string {
  const value = text.replace(/\s+/g, " ").trim();
  return value.length <= MAX_ERROR_CHARS ? value : value.slice(0, MAX_ERROR_CHARS - 1) + "…";
}

function changedPath(name: string, input: unknown): string | null {
  if (!PATH_MUTATIONS.has(name) || typeof input !== "object" || input === null) return null;
  const value = input as Record<string, unknown>;
  const candidate = typeof value.path === "string" ? value.path : typeof value.to === "string" ? value.to : "";
  return candidate.trim() || null;
}

type RunTrace = {
  runId: string;
  failed: string;
  steps: number;
  questions: number;
  calls: string[];
  files: Set<string>;
  /** Короткий финальный ответ модели: по нему видно, «сделал и соврал» это или честный отказ. */
  answer: string;
  /** Сколько сообщений агент сжал и выбросил за запуск: это и есть `contextTrims` отчёта. */
  contextTrims: number;
  /** Чтения файлов по порядку: из них считается `rereads` и `rereadsAfterCut`. */
  readCalls: EvalReadCall[];
  /** Шаг первого среза истории; `null` — среза не было. */
  firstCutStep: number | null;
};

type QuestionAsked = Extract<AgentEvent, { type: "question.asked" }>;

function observeRun(
  run: (emit: EventSink) => Promise<void>,
  onQuestion?: (event: QuestionAsked) => void,
): Promise<RunTrace> {
  const trace: RunTrace = { runId: "", failed: "", steps: 0, questions: 0, calls: [], files: new Set(), answer: "", contextTrims: 0, readCalls: [], firstCutStep: null };
  const emit: EventSink = event => {
    if (event.type === "run.started") trace.runId = event.runId;
    else if (event.type === "message.delta") trace.answer = (trace.answer + event.delta).slice(-500);
    else if (event.type === "run.failed") trace.failed = event.error;
    else if (event.type === "run.progress") {
      trace.steps = Math.max(trace.steps, event.step);
      // Сжатие и выбросы считаются вместе: оба — сокращение истории ради бюджета.
      const trims = (event.compacted ?? 0) + (event.dropped ?? 0);
      trace.contextTrims += trims;
      // Срез выполняется перед моделью этого шага, поэтому его шаг — граница «после среза».
      if (trims > 0 && trace.firstCutStep === null) trace.firstCutStep = event.step;
    }
    else if (event.type === "question.asked") onQuestion?.(event);
    else if (event.type === "tool.started") {
      trace.calls.push(event.name);
      if (event.name === "question.ask") trace.questions += 1;
      const changed = changedPath(event.name, event.input);
      if (changed) trace.files.add(changed);
      const readPath = readPathOf(event.name, event.input);
      if (readPath) trace.readCalls.push({ tool: event.name, path: readPath, step: trace.steps });
    }
  };
  return run(emit).then(() => trace);
}

/** Runs the task's own commands in order, stopping at the first failure — as a CI job would. */
async function runCommands(
  commands: string[],
  sandbox: SandboxConfig,
  deps: LiveAdapterDeps,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<{ command: string; result: LiveCommandResult }[]> {
  const outcomes: { command: string; result: LiveCommandResult }[] = [];
  for (const command of commands) {
    const result = await deps.runCommand(sandbox, command, sandbox.root, {
      timeoutMs,
      ...(signal ? { signal } : {}),
    });
    outcomes.push({ command, result });
    if (result.code !== 0) break;
  }
  return outcomes;
}

function failureReason(outcomes: { command: string; result: LiveCommandResult }[]): string {
  const failed = outcomes.find(outcome => outcome.result.code !== 0);
  if (!failed) return "";
  const detail = failed.result.stderr.trim() || failed.result.stdout.trim() || "код " + failed.result.code;
  return clip(failed.command + ": " + detail);
}

export function createLiveEvalAdapter(options: LiveAdapterOptions): EvalAdapter {
  const deps: LiveAdapterDeps = { ...defaultDeps(), ...options.deps };
  const commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const mode: AgentMode = options.mode ?? "developer";

  return async function runLiveTask(task: EvalTask, context): Promise<EvalObservation> {
    const fixture = fixtureForRepo(task.repo);
    // `project://имя` — настоящий проект этого аккаунта (например, клон нашего репозитория).
    // Такой проект копируется в новую песочницу: сеть и git-клон для этого не нужны.
    const existingProject = !fixture && typeof task.repo === "string" && task.repo.startsWith("project://")
      ? task.repo.slice("project://".length)
      : null;
    if (!fixture && !existingProject) {
      return { ok: false, error: "нет фикстуры для " + (task.repo ?? "задачи " + task.id) };
    }

    const project = await deps.createProject("eval: " + task.id, options.userId);
    const projectId = project.id;
    try {
      const conversation = await deps.createConversation(projectId, "eval " + task.id);
      const sandbox = await deps.getSandbox(projectId, options.userId);
      if (fixture) await materializeFixture(sandbox.root, fixture);
      else await copyExistingProject(existingProject as string, options.userId, sandbox.root);

      const request: AgentRunRequest = {
        projectId,
        conversationId: conversation.id,
        messages: [{ role: "user", content: task.prompt } satisfies ChatMessage],
        userId: options.userId,
        plan: options.plan,
        mode,
        reasoning: "auto",
        ...(options.model ? { model: options.model } : {}),
      };
      const answerQuestion = options.autoAnswer === false
        ? undefined
        : (event: QuestionAsked) => {
          const selected = options.answerQuestion?.(event) ?? event.options.slice(0, 1).map(option => option.label);
          if (selected.length) deps.resolveQuestion(event.requestId, selected);
        };
      const trace = await observeRun(
        emit => deps.runAgent(request, emit, context.signal),
        answerQuestion,
      );
      // Одна строка на задачу: по ней видно, работал ли агент вообще, не открывая отчёт.
      console.log("[eval] " + task.id + " project=" + projectId + " run=" + (trace.runId || "—") +
        " steps=" + trace.steps + " calls=" + trace.calls.length + (trace.failed ? " failed" : ""));

      const usage = trace.runId
        ? await deps.getRunUsage(options.userId, trace.runId).catch(() => null)
        : null;
      const reads = summarizeReads(trace.readCalls, trace.firstCutStep);
      // Закупочная стоимость в рублях: отчёт раньше всегда показывал $0.0000, потому что цену
      // никто не считал. Цена берётся по модели каталога, которой шёл прогон.
      const prices = evalTokenPrices(options.model ?? "nestdev");
      const rub = usage && prices
        ? costRubForUsage({ input: usage.input, output: usage.output, ...(usage.cached !== undefined ? { cached: usage.cached } : {}) }, prices)
        : undefined;

      // Проверки проекта восстанавливаются из фикстуры: агент мог ослабить или удалить чужой
      // тест, и тогда зелёный `npm test` ничего не доказывал бы. Свои тесты агент может
      // добавлять — они остаются; исходные файлы `tests/` берутся из фикстуры как есть.
      // Для задач про деньги это и есть отдельная проверка: тест повторной оплаты нельзя
      // обойти правкой теста.
      if (fixture) await restoreOriginalTests(sandbox.root, fixture);
      // Verification runs even after a failed run: it says whether the work is actually there,
      // while `ok` still reports the failure instead of hiding it behind green commands.
      const commands = await runCommands(task.verify, sandbox, deps, context.signal, commandTimeoutMs);
      const commandsOk = commands.every(outcome => outcome.result.code === 0);

      const check = EVAL_CHECKS[task.id];
      let checkFailure = "";
      if (check) {
        const checkFile = path.join(sandbox.root, CHECK_FILE);
        await writeFile(checkFile, check.script, "utf8");
        try {
          const result = await deps.runCommand(sandbox, "node " + CHECK_FILE, sandbox.root, {
            timeoutMs: commandTimeoutMs,
            ...(context.signal ? { signal: context.signal } : {}),
          });
          if (result.code !== 0) {
            checkFailure = clip(result.stderr.trim() || result.stdout.trim() || "проверка не прошла");
          }
        } finally {
          await rm(checkFile, { force: true });
        }
      }

      const testCommands = commands.filter(outcome => /\btest\b/i.test(outcome.command));
      const testsPassed = testCommands.length
        ? testCommands.every(outcome => outcome.result.code === 0)
        : undefined;

      return {
        ok: !trace.failed && commandsOk && !checkFailure && !context.signal?.aborted,
        ...(testsPassed !== undefined ? { testsPassed } : {}),
        steps: trace.steps || undefined,
        tokens: usage ? { input: usage.input, output: usage.output, cached: usage.cached } : undefined,
        ...(rub !== undefined ? { costRub: rub } : {}),
        // Доля кэша у провайдера: без неё в отчёте всегда был бы ноль, хотя `[cache]` в логе живой.
        ...(usage && usage.input > 0 ? { cacheHitRate: usage.cached / usage.input } : {}),
        ...(trace.contextTrims ? { contextTrims: trace.contextTrims } : {}),
        ...(reads.reads ? { reads: reads.reads } : {}),
        ...(reads.rereads ? { rereads: reads.rereads } : {}),
        ...(reads.rereadsAfterCut ? { rereadsAfterCut: reads.rereadsAfterCut } : {}),
        filesChanged: [...trace.files],
        interventions: trace.questions,
        toolCalls: summarizeToolCalls(trace.calls),
        ...(trace.answer.trim() || usage?.estimated
          ? {
            notes: [
              trace.answer.trim() ? "ответ модели: " + clip(trace.answer) : "",
              usage?.estimated ? "токены оценены провайдером, а не измерены" : "",
            ].filter(Boolean).join("; "),
          }
          : {}),
        error: trace.failed || failureReason(commands) || checkFailure || undefined,
      } satisfies EvalObservation;
    } finally {
      await deps.stopPreview(projectId).catch(() => undefined);
      if (!options.keepProjects) {
        await deps.deleteProject(projectId, options.userId).catch(error => {
          console.error("[eval] не удалось удалить временный проект " + projectId + ": " + String(error));
        });
      }
    }
  };
}
