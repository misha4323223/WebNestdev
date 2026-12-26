import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../lib/types";
import { buildAgentFeed } from "./agent-feed";
import { RunArchiveBody } from "./RunArchiveBody";

function toolResult(id: string): ChatMessage {
  return { role: "tool", content: JSON.stringify({ content: "ok" }), tool_call_id: id };
}

describe("RunArchiveBody", () => {
  it("показывает раскрытую работу в исходном порядке под окончательным ответом", () => {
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
    const archive = feed.archives.get(4)!;
    const { container } = render(<RunArchiveBody archive={archive} feed={feed} renderMessage={index => <p data-testid={"msg-" + index}>ответ {index}</p>}/>);
    const text = container.textContent ?? "";
    expect(text).toContain("Прочитал a.ts");
    expect(text).toContain("ответ 2");
    expect(text).toContain("Прочитал b.ts");
    expect(text.indexOf("Прочитал a.ts")).toBeLessThan(text.indexOf("ответ 2"));
    expect(text.indexOf("ответ 2")).toBeLessThan(text.indexOf("Прочитал b.ts"));
  });
});
