import { describe, expect, it } from "vitest";
import type { AgentAction, ChatMessage } from "../../lib/types";
import { buildAgentFeed, feedMediaFromActions, feedMediaOfAction, lastSettledMessageIndex } from "./agent-feed";

function toolResult(id: string, output: unknown): ChatMessage {
  return { role: "tool", content: JSON.stringify(output), tool_call_id: id };
}

describe("buildAgentFeed", () => {
  it("ставит действия до промежуточного ответа и после него, а не одной кучей", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Переделай чат" },
      { role: "assistant", content: "", tool_calls: [{ id: "a1", name: "fs.read", arguments: { path: "src/App.tsx" } }] },
      toolResult("a1", { content: "export const App = 1;", offset: 0, truncated: false }),
      { role: "assistant", content: "", tool_calls: [{ id: "a2", name: "terminal.exec", arguments: { command: "npm test" } }] },
      toolResult("a2", { exitCode: 0, stdout: "ok", stderr: "" }),
      { role: "assistant", content: "Промежуточный ответ: тесты зелёные, теперь поправлю стили." },
      { role: "assistant", content: "", tool_calls: [{ id: "a3", name: "fs.edit", arguments: { path: "src/styles.css", oldText: "a", newText: "b" } }] },
      toolResult("a3", { ok: true }),
      { role: "assistant", content: "Готово, стили поправлены." },
    ];
    const times = [
      "2026-12-25T10:00:00.000Z",
      "2026-12-25T10:00:01.000Z",
      "2026-12-25T10:00:04.000Z",
      "2026-12-25T10:00:05.000Z",
      "2026-12-25T10:00:09.000Z",
      "2026-12-25T10:00:10.000Z",
      "2026-12-25T10:00:20.000Z",
      "2026-12-25T10:00:23.000Z",
      "2026-12-25T10:00:24.000Z",
    ];
    const feed = buildAgentFeed({ messages, messageTimes: times });
    expect(feed.groups).toHaveLength(2);
    const [first, second] = feed.groups;
    expect(first?.anchor).toBe(0);
    expect(first?.actions.map(action => action.id)).toEqual(["a1", "a2"]);
    expect(first?.durationMs).toBe(8000);
    expect(first?.running).toBe(false);
    expect(second?.anchor).toBe(3);
    expect(second?.actions.map(action => action.id)).toEqual(["a3"]);
    expect(second?.durationMs).toBe(3000);
    expect(feed.byAnchor.get(0)?.map(group => group.id)).toEqual([first?.id]);
    expect(feed.byAnchor.get(3)?.map(group => group.id)).toEqual([second?.id]);
    expect(feed.lastSettledIndex).toBe(5);
    // Время всей работы — одной строкой после окончательного ответа, а не в промежуточной группе.
    expect([...feed.workSummary.entries()]).toEqual([[5, 11000]]);
    // Промежуточный ответ и обе группы действий уходят в свёрнутую работу под ответом.
    const archive = feed.archives.get(5);
    expect(archive?.finalIndex).toBe(5);
    expect(archive?.messageIndexes).toEqual([3]);
    expect(archive?.groups.map(group => group.id)).toEqual([first?.id, second?.id]);
    expect(archive?.durationMs).toBe(11000);
    expect([...feed.archivedGroups].sort()).toEqual([first?.id, second?.id].sort());
  });

  it("не считает текст шага с вызовом инструмента окончательным ответом", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Проверь проект" },
      { role: "assistant", content: "Сначала посмотрю файлы.", tool_calls: [{ id: "a1", name: "fs.read", arguments: { path: "src/App.tsx" } }] },
      toolResult("a1", { content: "ok", offset: 0, truncated: false }),
      { role: "assistant", content: "Готово." },
    ];
    const times = [
      "2026-12-25T10:00:00.000Z",
      "2026-12-25T10:00:01.000Z",
      "2026-12-25T10:00:04.000Z",
      "2026-12-25T10:00:05.000Z",
    ];
    const feed = buildAgentFeed({ messages, messageTimes: times });
    expect([...feed.workSummary.entries()]).toEqual([[2, 3000]]);
    const archive = feed.archives.get(2);
    expect(archive?.messageIndexes).toEqual([1]);
    expect(archive?.groups).toHaveLength(1);
  });

  it("не сворачивает оборванный запуск без окончательного ответа", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Сделай" },
      { role: "assistant", content: "", tool_calls: [{ id: "a1", name: "fs.read", arguments: { path: "src/a.ts" } }] },
      toolResult("a1", { content: "ok" }),
    ];
    const times = [
      "2026-12-25T10:00:00.000Z",
      "2026-12-25T10:00:01.000Z",
      "2026-12-25T10:00:04.000Z",
    ];
    const feed = buildAgentFeed({ messages, messageTimes: times });
    expect(feed.workSummary.size).toBe(0);
    expect(feed.archives.size).toBe(0);
  });

  it("показывает текст шага до его вызовов инструментов, а не после", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Проверь проект" },
      {
        role: "assistant",
        content: "Сначала посмотрю файлы.",
        tool_calls: [{ id: "a1", name: "fs.list", arguments: { path: "src" } }],
      },
      toolResult("a1", [{ name: "App.tsx", type: "file" }]),
      { role: "assistant", content: "Готово." },
    ];
    const feed = buildAgentFeed({ messages });
    expect(feed.groups).toHaveLength(1);
    // Видимые реплики: 0 — запрос, 1 — текст шага, 2 — финальный ответ. Действия идут после текста шага.
    expect(feed.groups[0]?.anchor).toBe(1);
    expect(feed.byAnchor.get(0)).toBeUndefined();
  });

  it("добавляет текущие действия из сокета к последней реплике с текстом и запускает тикающий заголовок", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Сделай кнопку" },
      { role: "assistant", content: "" },
    ];
    const liveActions: AgentAction[] = [
      { id: "live-1", name: "fs.read", target: "src/App.tsx", status: "done", startedAt: 1000, durationMs: 500, live: true, anchorIndex: 0, input: { path: "src/App.tsx" } },
      { id: "live-2", name: "terminal.exec", target: "npm test", status: "running", startedAt: 2000, live: true, anchorIndex: 0, input: { command: "npm test" } },
    ];
    const feed = buildAgentFeed({ messages, liveActions, running: true });
    expect(feed.groups).toHaveLength(1);
    expect(feed.groups[0]?.live).toBe(true);
    expect(feed.groups[0]?.running).toBe(true);
    expect(feed.groups[0]?.anchor).toBe(0);
    expect(feed.groups[0]?.startedAt).toBe(1000);
    // Завершённые сохранённые действия без флага live не подмешиваются как текущие.
    const withPersisted: AgentAction[] = [{ id: "old", name: "fs.read", target: "old.ts", status: "done", startedAt: 1 }];
    const persistedFeed = buildAgentFeed({ messages, liveActions: [...withPersisted, ...liveActions], running: true });
    expect(persistedFeed.groups).toHaveLength(1);
    expect(persistedFeed.groups[0]?.actions.map(action => action.id)).toEqual(["live-1", "live-2"]);
    // Пока запуск идёт, итог работы ещё не показывается и ничего не сворачивается.
    expect(persistedFeed.workSummary.size).toBe(0);
    expect(persistedFeed.archives.size).toBe(0);
  });

  it("сразу показывает работающую группу после отправки, пока действий ещё нет", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Сделай" },
      { role: "assistant", content: "" },
    ];
    const feed = buildAgentFeed({ messages, running: true, runStartedAt: 5000 });
    expect(feed.groups).toHaveLength(1);
    expect(feed.groups[0]).toMatchObject({ running: true, live: true, anchor: 0, startedAt: 5000, actions: [] });
    expect(feed.archives.size).toBe(0);
  });

  it("не считает завершённые группы текущего запуска работающими", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Сделай" },
      { role: "assistant", content: "Промежуточный ответ" },
      { role: "assistant", content: "" },
    ];
    const liveActions: AgentAction[] = [
      { id: "a1", name: "fs.read", target: "a.ts", status: "done", startedAt: 1000, durationMs: 400, live: true, anchorIndex: 0 },
      { id: "a2", name: "terminal.exec", target: "ls", status: "running", startedAt: 2000, live: true, anchorIndex: 1 },
    ];
    const feed = buildAgentFeed({ messages, liveActions, running: true });
    expect(feed.groups).toHaveLength(2);
    expect(feed.groups.find(group => group.anchor === 0)?.running).toBe(false);
    expect(feed.groups.find(group => group.anchor === 1)?.running).toBe(true);
  });
});

describe("feedMediaOfAction", () => {
  it("достаёт изображение и ролик только при shownInChat", () => {
    const image: AgentAction = {
      id: "i1",
      name: "image.generate",
      target: "кот в шляпе",
      status: "done",
      startedAt: 1,
      input: { prompt: "кот в шляпе" },
      output: { ok: true, url: "https://storage.example/cat.png", name: "cat.png", shownInChat: true },
    };
    expect(feedMediaOfAction(image)).toEqual({ url: "https://storage.example/cat.png", path: "cat.png", prompt: "кот в шляпе" });
    expect(feedMediaOfAction({ ...image, output: { ok: true, url: "https://storage.example/cat.png", name: "cat.png" } })).toBeNull();
    const video: AgentAction = { ...image, id: "v1", name: "video.generate", output: { ok: true, url: "https://storage.example/cat.mp4", name: "cat.mp4", shownInChat: true } };
    expect(feedMediaOfAction(video)?.kind).toBe("video");
  });

  it("показывает финальный снимок страницы и убирает повторы", () => {
    const shot: AgentAction = {
      id: "s1",
      name: "browser.screenshot",
      target: "/",
      status: "done",
      startedAt: 1,
      input: { path: "/", show: true },
      output: {
        ok: true,
        shownInChat: true,
        viewport: "mobile",
        pageUrl: "/api/projects/p/preview/open/",
        screenshot: { path: ".webnestdev/screenshots/mobile.png", bucketUrl: "https://storage.example/mobile.png", url: "/api/projects/p/screenshot?path=mobile.png" },
      },
    };
    expect(feedMediaFromActions([shot, shot])).toEqual([{
      url: "https://storage.example/mobile.png",
      path: ".webnestdev/screenshots/mobile.png",
      prompt: "Снимок страницы mobile",
      pageUrl: "/api/projects/p/preview/open/",
      kind: "screenshot",
    }]);
    const diagnostic = { ...shot, output: { ...(shot.output as Record<string, unknown>), shownInChat: false } };
    expect(feedMediaFromActions([diagnostic])).toEqual([]);
  });
});

describe("lastSettledMessageIndex", () => {
  it("пропускает служебные сообщения с результатами и пустые ходы", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Запрос" },
      { role: "assistant", content: "", tool_calls: [{ id: "t1", name: "fs.read", arguments: {} }] },
      toolResult("t1", { content: "текст" }),
      { role: "assistant", content: "" },
    ];
    expect(lastSettledMessageIndex(messages)).toBe(0);
  });
});
