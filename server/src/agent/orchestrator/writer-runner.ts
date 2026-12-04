import type { AgentRunRequest, ChatMessage, WriterRequest, WriterResult, WriterRunner } from "../../types.js";
import type { Provider, ProviderToolCall } from "../../provider.js";
import type { AgentContext, EventSink } from "../types.js";
import type { StepBudget, StepUsage } from "../step-runner.js";
import { runBudgetedStep } from "../step-runner.js";
import { executeTool } from "../tool-executor.js";
import { DEFAULT_CHARS_PER_TOKEN } from "../context-budget.js";
import {
  WRITER_TOOL_NAMES,
  WRITER_WRITE_TOOLS,
  allowedWriterCall,
  normalizeWriterPath,
  normalizeWriterRequest,
} from "./writers.js";

/**
 * A scoped implementer subagent: its own context, its own file list, its own step budget. It
 * returns a short JSON result to the main agent instead of appending its reading and reasoning to
 * the main conversation.
 *
 * Isolation is by scope, not by filesystem: writers run sequentially in the same project
 * worktree, and `allowedWriterCall` refuses every write outside the assignment before the tool
 * runs. That is the honest first version of stage 4 — disjoint owners, separate contexts, no
 * merge. Parallel worktrees and patch-based merging are a later layer and are not pretended here.
 */
export const WRITER_MAX_STEPS = 10;
export const WRITER_BUDGET_TOKENS = 40_000;
export const WRITER_MAX_MESSAGES = 20;
const WRITER_SUMMARY_CHARS = 1_500;
const WRITER_TOOL_OUTPUT_CHARS = 4_000;
const WRITER_TASK_CHARS = 2_000;

const WRITE_TOOLS = new Set<string>(WRITER_WRITE_TOOLS);

const WRITER_PROMPT = [
  "Ты — implementer-субагент основного агента. У тебя отдельный контекст и своя часть работы.",
  "Меняй только файлы из своего списка. Чтение любого файла проекта разрешено; запись и правка — только в свои файлы.",
  "Любой другой инструмент будет отклонён: у тебя нет терминала, установки пакетов, сети, git-коммитов и других субагентов.",
  "Сначала прочитай нужное (fs.grep, fs.outline, затем fs.read окнами), потом сделай минимальные правки через fs.edit или fs.write.",
  "Не переписывай чужие файлы, не трогай конфигурацию вне своего списка и не повторяй один и тот же вызов.",
  "В конце верни ТОЛЬКО один JSON без markdown и без текста вокруг:",
  '{"ok":true,"summary":"что изменено и как проверено"}',
  "Если часть выполнить невозможно, верни {\"ok\":false,\"summary\":\"точная причина\"}.",
].join("\n");

export function parseWriterResult(text: string): { ok: boolean; summary: string } {
  const raw = (text ?? "").trim();
  if (!raw) return { ok: false, summary: "Исполнитель не вернул ответ." };
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const from = cleaned.indexOf("{");
  const to = cleaned.lastIndexOf("}");
  if (from >= 0 && to > from) {
    try {
      const value = JSON.parse(cleaned.slice(from, to + 1)) as Record<string, unknown>;
      const summary = typeof value.summary === "string" ? value.summary.trim() : "";
      if (summary) {
        return { ok: value.ok !== false, summary: summary.slice(0, WRITER_SUMMARY_CHARS) };
      }
    } catch {
      // A malformed JSON is still a useful text answer; the main agent judges it below.
    }
  }
  return { ok: true, summary: cleaned.slice(0, WRITER_SUMMARY_CHARS) };
}

function boundWriterOutput(output: unknown) {
  let text: string;
  try {
    text = JSON.stringify(output ?? null);
  } catch {
    text = String(output);
  }
  return text.length <= WRITER_TOOL_OUTPUT_CHARS
    ? text
    : text.slice(0, WRITER_TOOL_OUTPUT_CHARS) + "\n…[вывод сокращён; запроси более узкий фрагмент]";
}

function writerMessages(task: string, assignment: WriterRequest["assignments"][number]): ChatMessage[] {
  return [
    { role: "system", content: WRITER_PROMPT },
    {
      role: "user",
      content:
        "ЗАДАЧА ЗАПУСКА:\n" + task.slice(0, WRITER_TASK_CHARS) +
        "\n\nТВОЯ ЧАСТЬ: «" + assignment.title + "»" +
        "\n\nФАЙЛЫ (только они):\n" + assignment.files.map(file => "- " + file).join("\n") +
        "\n\nИНСТРУКЦИИ:\n" + assignment.instructions +
        "\n\nВерни итог одним JSON-объектом.",
    },
  ];
}

export type WriterRunnerOptions = {
  provider: Provider;
  model: string;
  runId: string;
  request: AgentRunRequest;
  emit: EventSink;
  signal?: AbortSignal;
  maxSteps?: number;
  budget?: StepBudget;
  /** Расход исполнителя входит в общий расход запуска: токены потрачены одной задачей. */
  onUsage?: (usage: StepUsage) => void;
  /** Для тестов: подмена исполнителя инструментов. */
  execute?: (call: ProviderToolCall, context: AgentContext) => Promise<unknown>;
};

/**
 * Creates the runner once per run. Each assignment gets a fresh history and a fresh step budget;
 * the provider, the run and the accumulated usage are shared. Events from a writer do not become
 * the main answer, so only provider waits are forwarded to the panel.
 */
export function createWriterRunner(options: WriterRunnerOptions): WriterRunner {
  const maxSteps = Math.max(1, Math.floor(options.maxSteps ?? WRITER_MAX_STEPS));
  const defaultBudget: StepBudget = options.budget ?? {
    budgetTokens: WRITER_BUDGET_TOKENS,
    charsPerToken: DEFAULT_CHARS_PER_TOKEN,
    maxMessages: WRITER_MAX_MESSAGES,
  };
  const execute = options.execute ?? executeTool;
  const writerEmit: EventSink = event => {
    if (event.type === "run.retrying") options.emit(event);
  };

  const runOne = async (task: string, assignment: WriterRequest["assignments"][number]): Promise<WriterResult> => {
    const messages = writerMessages(task, assignment);
    let budget: StepBudget = { ...defaultBudget };
    const changedFiles = new Set<string>();
    let lastText = "";
    const contextFor = (step: number): AgentContext => ({
      runId: options.runId,
      request: options.request,
      emit: writerEmit,
      ...(options.signal ? { signal: options.signal } : {}),
      step,
      toolNames: WRITER_TOOL_NAMES,
      model: options.model,
      // Механическая правка: глубокое рассуждение здесь дороже, чем полезно.
      reasoning: "low",
    });

    for (let step = 1; step <= maxSteps; step++) {
      if (options.signal?.aborted) throw new Error("Запуск агента отменён");
      const run = await runBudgetedStep(options.provider, messages, options.model, contextFor(step), budget);
      budget = run.budget;
      options.onUsage?.(run.result.usage);
      if (run.result.text.trim()) lastText = run.result.text;
      if (!run.result.calls.length) {
        const parsed = parseWriterResult(lastText);
        return {
          title: assignment.title,
          ok: parsed.ok,
          files: [...assignment.files],
          changedFiles: [...changedFiles],
          summary: parsed.summary,
          steps: step,
        };
      }
      messages.push({
        role: "assistant",
        content: run.result.text,
        tool_calls: run.result.calls,
        ...(run.result.reasoning ? { reasoning: run.result.reasoning } : {}),
      });
      for (const call of run.result.calls) {
        if (options.signal?.aborted) throw new Error("Запуск агента отменён");
        const verdict = allowedWriterCall(assignment, call.name, call.arguments);
        if (!verdict.allowed) {
          messages.push({
            role: "tool",
            content: JSON.stringify({ ok: false, error: verdict.reason }),
            tool_call_id: call.id,
          });
          continue;
        }
        try {
          const output = await execute(call, contextFor(step));
          if (WRITE_TOOLS.has(call.name)) {
            const file = normalizeWriterPath((call.arguments as { path?: unknown }).path);
            if (file) changedFiles.add(file);
          }
          messages.push({ role: "tool", content: boundWriterOutput(output), tool_call_id: call.id });
        } catch (error) {
          messages.push({
            role: "tool",
            content: JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }),
            tool_call_id: call.id,
          });
        }
      }
    }

    return {
      title: assignment.title,
      ok: false,
      files: [...assignment.files],
      changedFiles: [...changedFiles],
      summary: lastText.trim()
        ? lastText.trim().slice(0, WRITER_SUMMARY_CHARS)
        : "Исполнитель не успел завершить часть за " + maxSteps + " шагов.",
      steps: maxSteps,
      error: "step_limit",
    };
  };

  return async input => {
    const request = normalizeWriterRequest(input);
    const results: WriterResult[] = [];
    for (const assignment of request.assignments) {
      results.push(await runOne(request.task, assignment));
    }
    return results;
  };
}
