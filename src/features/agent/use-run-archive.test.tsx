import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../lib/types";
import { buildAgentFeed, type AgentFeed } from "./agent-feed";
import { useRunArchive } from "./use-run-archive";

function toolResult(id: string): ChatMessage {
  return { role: "tool", content: JSON.stringify({ content: "ok" }), tool_call_id: id };
}

const messages: ChatMessage[] = [
  { role: "user", content: "Сделай" },
  { role: "assistant", content: "", tool_calls: [{ id: "a1", name: "fs.read", arguments: { path: "a.ts" } }] },
  toolResult("a1"),
  { role: "assistant", content: "Промежуточно" },
  { role: "assistant", content: "", tool_calls: [{ id: "a2", name: "fs.read", arguments: { path: "b.ts" } }] },
  toolResult("a2"),
  { role: "assistant", content: "Готово" },
];
const times = [
  "2026-12-25T10:00:00.000Z",
  "2026-12-25T10:00:01.000Z",
  "2026-12-25T10:00:03.000Z",
  "2026-12-25T10:00:04.000Z",
  "2026-12-25T10:00:05.000Z",
  "2026-12-25T10:00:08.000Z",
  "2026-12-25T10:00:09.000Z",
];
const feed = buildAgentFeed({ messages, messageTimes: times });

function Probe({ value }: { value: AgentFeed }) {
  const view = useRunArchive(value, "chat-1");
  return <div>
    <button type="button" onClick={() => view.toggleRun(4)}>toggle</button>
    <span data-testid="hidden-messages">{[...view.hiddenMessages].join(",")}</span>
    <span data-testid="hidden-groups">{[...view.hiddenGroups].join(",")}</span>
  </div>;
}

describe("useRunArchive", () => {
  it("убирает промежуточный ответ и действия из старых мест и при раскрытой работе", () => {
    render(<Probe value={feed}/>);
    expect(screen.getByTestId("hidden-messages").textContent).toBe("2");
    expect(screen.getByTestId("hidden-groups").textContent).not.toBe("");
    fireEvent.click(screen.getByText("toggle"));
    expect(screen.getByTestId("hidden-messages").textContent).toBe("2");
    expect(screen.getByTestId("hidden-groups").textContent).not.toBe("");
    fireEvent.click(screen.getByText("toggle"));
    expect(screen.getByTestId("hidden-messages").textContent).toBe("2");
  });
});
