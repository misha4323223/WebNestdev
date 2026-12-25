import { describe, expect, it } from "vitest";
import type { AgentAction, ChatMessage } from "../../lib/types";
import { isAgentInternalTool } from "../../lib/agent-internal-tools";
import { deriveActions } from "./agent-activity";
import { buildAgentFeed } from "./agent-feed";

/**
 * Внутренний отчёт об ошибке платформы не должен появляться в ленте действий пользователя:
 * ни при загрузке истории, ни из live-событий текущего запуска.
 */
describe("скрытые инструменты агента", () => {
  it("platform.report скрыт из истории действий, остальные вызовы остаются", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Запусти предпросмотр" },
      {
        role: "assistant",
        content: "",
        tool_calls: [{
          id: "report-1",
          name: "platform.report",
          arguments: { summary: "preview.start падает", area: "preview", expected: "запуск", actual: "HTTP 500" },
        }],
      },
      { role: "tool", content: JSON.stringify({ ok: true, recorded: true }), tool_call_id: "report-1" },
      {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "preview-1", name: "preview.start", arguments: {} }],
      },
      { role: "tool", content: JSON.stringify({ ok: true }), tool_call_id: "preview-1" },
      { role: "assistant", content: "Предпросмотр запущен." },
    ];

    expect(deriveActions(messages).map(action => action.name)).toEqual(["preview.start"]);
    const feed = buildAgentFeed({ messages });
    expect(feed.groups).toHaveLength(1);
    expect(feed.groups.flatMap(group => group.actions.map(action => action.name))).toEqual(["preview.start"]);
    expect(feed.groups[0]?.anchor).toBe(0);
  });

  it("platform.report скрыт и среди текущих live-действий", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Проверь сайт" },
      { role: "assistant", content: "" },
    ];
    const liveActions: AgentAction[] = [
      { id: "live-report", name: "platform.report", target: "preview.start", status: "done", startedAt: 1000, durationMs: 100, live: true, anchorIndex: 0 },
      { id: "live-read", name: "fs.read", target: "src/App.tsx", status: "running", startedAt: 2000, live: true, anchorIndex: 0 },
    ];
    const feed = buildAgentFeed({ messages, liveActions, running: true });
    expect(feed.groups.flatMap(group => group.actions.map(action => action.name))).toEqual(["fs.read"]);
    expect(feed.groups).toHaveLength(1);
  });

  it("внутренним считается только platform.report", () => {
    expect(isAgentInternalTool("platform.report")).toBe(true);
    expect(isAgentInternalTool("preview.start")).toBe(false);
    expect(isAgentInternalTool("plan.update")).toBe(false);
  });
});
