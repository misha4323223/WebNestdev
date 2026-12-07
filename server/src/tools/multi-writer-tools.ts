import { registerTool } from "../tool-registry.js";
import { normalizeWriterRequest } from "../agent/orchestrator/writers.js";
import { mergeSummary } from "../agent/orchestrator/merge.js";

/**
 * `agent.delegate` is the model-facing entrance to the multi-writer layer. The tool is only
 * offered when `AGENT_MULTI_WRITER` is enabled; the handler checks the injected runner again, so
 * even a guessed call on a different run cannot start a writer.
 *
 * The result is the merge summary, not the writers' full transcripts: the main agent needs to
 * know which files changed, whether a writer failed, and whether two writers touched one file.
 */
const WRITER_SUMMARY_CHARS = 1_200;

const DELEGATE_PARAMETERS = {
  type: "object",
  additionalProperties: false,
  properties: {
    task: {
      type: "string",
      description: "The original task of this run, in the user's language. Writers use it for context.",
    },
    assignments: {
      type: "array",
      minItems: 2,
      maxItems: 3,
      description:
        "Independent parts of the work. Every file must have exactly one owner; two writers editing one file are rejected.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "files", "instructions"],
        properties: {
          title: { type: "string", description: "Short name of the part" },
          files: {
            type: "array",
            minItems: 1,
            maxItems: 24,
            items: { type: "string" },
            description: "Project-relative files this writer may edit",
          },
          instructions: { type: "string", description: "What to change and how to check it" },
        },
      },
    },
  },
  required: ["task", "assignments"],
} as const;

registerTool({
  name: "agent.delegate",
  description:
    "Run 2–3 scoped implementer subagents with separate contexts and disjoint file lists. Use it only when a task genuinely splits into independent file groups (for example two different pages or modules); " +
    "do not use it for one file, for files two writers would share, or for work that needs a decision from the whole task. " +
    "Each writer may read any project file and edit only its own files; shell, installs, network and git are unavailable to writers. " +
    "When a private copy of the project can be made, the writers run in parallel and their patches are merged afterwards; otherwise they run one after another in the shared tree and each result says isolation: 'shared'. " +
    "Each writer returns a short summary. Input: {task:string, assignments:[{title:string, files:string[], instructions:string}]}.",
  parameters: DELEGATE_PARAMETERS,
  execute: async (input, context) => {
    if (!context.writer) {
      throw new Error(
        "agent.delegate недоступен: мульти-исполнитель выключен (AGENT_MULTI_WRITER=0). " +
          "Сделайте работу самостоятельно, обычными инструментами.",
      );
    }
    const request = normalizeWriterRequest(input);
    const results = await context.writer(request);
    const merge = mergeSummary(results);
    // One line per delegation for operators: who worked in which mode and what reached the
    // project. The full transcripts stay in the conversation; this is the auditable summary.
    console.log(
      "[agent] delegate: " +
        results
          .map(result =>
            result.title +
            ":" +
            (result.ok ? "ok" : "fail") +
            "/" +
            (result.isolation ?? "shared") +
            "/" +
            result.changedFiles.length +
            "f/" +
            result.steps +
            "s",
          )
          .join(", ") +
        " merged=" +
        merge.changedFiles.length +
        " conflicts=" +
        merge.conflicts.length +
        " failed=" +
        merge.failed.length,
    );
    return {
      ok: merge.ready,
      changedFiles: merge.changedFiles,
      writers: results.map(result => ({
        title: result.title,
        ok: result.ok,
        files: result.files,
        changedFiles: result.changedFiles,
        steps: result.steps,
        isolation: result.isolation ?? "shared",
        ...(result.tools ? { tools: result.tools } : {}),
        summary: result.summary.slice(0, WRITER_SUMMARY_CHARS),
        ...(result.error ? { error: result.error } : {}),
      })),
      ...(merge.conflicts.length ? { conflicts: merge.conflicts } : {}),
      ...(merge.failed.length ? { failedWriters: merge.failed } : {}),
      ...(merge.outsideScope.length ? { outsideScope: merge.outsideScope } : {}),
      next:
        "Проверьте изменения обычной проверкой проекта (сборка/тесты/preview) до завершения запуска. " +
        "isolation=cow значит каждый исполнитель работал в своей копии, а правки слиты патчем; " +
        "isolation=shared — прежний общий worktree. Если исполнитель вернул ok:false или конфликт, исправьте это сами; " +
        "не запускайте того же исполнителя с теми же файлами.",
    };
  },
});
