import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../lib/types";
import { buildReasoningTraces } from "./reasoning-trace";

describe("buildReasoningTraces", () => {
  it("передаёт в таймлайн готовые label/repeats, а не только title", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "проверь" },
      {
        role: "assistant",
        content: "",
        reasoningBlocks: [
          {
            id: "step-1",
            runId: "run-1",
            kind: "step",
            title: "Шаг 1 · чтение файла",
            label: "чтение файла",
            text: "смотрю файл",
            step: 1,
            status: "done",
            startedAt: "2026-12-06T10:00:00.000Z",
          },
          {
            id: "step-2",
            runId: "run-1",
            kind: "step",
            title: "Шаг 2 · команда +1",
            label: "команда",
            repeats: 1,
            text: "запускаю проверку",
            step: 2,
            status: "done",
            startedAt: "2026-12-06T10:00:01.000Z",
          },
        ],
      },
    ];

    const trace = [...buildReasoningTraces(messages, -1).values()][0];
    expect(trace?.steps.map(step => ({ step: step.step, label: step.label, repeats: step.repeats }))).toEqual([
      { step: 1, label: "чтение файла", repeats: undefined },
      { step: 2, label: "команда", repeats: 1 },
    ]);
  });
});
