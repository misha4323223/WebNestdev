import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AgentActionGroup, FeedMediaCard } from "./AgentFeed";
import type { FeedActionGroup } from "./agent-feed";

function group(overrides: Partial<FeedActionGroup> = {}): FeedActionGroup {
  return {
    id: "actions-a1",
    anchor: 0,
    live: false,
    running: false,
    errors: 0,
    durationMs: 65_000,
    media: [],
    actions: [
      {
        id: "a1",
        name: "fs.read",
        target: "src/App.tsx",
        status: "done",
        startedAt: 0,
        input: { path: "src/App.tsx" },
        output: { content: "export const App = () => null;", offset: 0, truncated: false },
      },
      {
        id: "a2",
        name: "web.search",
        target: "react hooks",
        status: "done",
        startedAt: 0,
        input: { query: "react hooks" },
        output: {
          ok: true,
          results: [{ title: "Hooks at a Glance", url: "https://react.dev/learn/hooks", snippet: "Hooks let you use state." }],
        },
      },
    ],
    ...overrides,
  };
}

describe("AgentActionGroup", () => {
  it("показывает в заголовке только время работы, без счётчиков действий и ошибок", () => {
    render(<AgentActionGroup group={group({ errors: 2 })}/>);
    expect(screen.getByText("Работал 1 мин 5 с")).toBeTruthy();
    expect(screen.queryByText(/действи/)).toBeNull();
    expect(screen.queryByText(/Ошибок/)).toBeNull();
    expect(screen.getByText("Прочитал src/App.tsx")).toBeTruthy();
    expect(screen.getByText("Искал в интернете «react hooks»")).toBeTruthy();
    // Подробности строк закрыты до нажатия.
    expect(screen.queryByText("Содержимое файла")).toBeNull();
  });

  it("раскрывает, что прочитал агент, и результаты поиска в интернете", () => {
    render(<AgentActionGroup group={group()}/>);
    fireEvent.click(screen.getByText("Прочитал src/App.tsx"));
    expect(screen.getByText("Содержимое файла")).toBeTruthy();
    expect(screen.getByText("export const App = () => null;")).toBeTruthy();
    fireEvent.click(screen.getByText("Искал в интернете «react hooks»"));
    expect(screen.getByText("Поиск в интернете")).toBeTruthy();
    expect(screen.getByText("Hooks at a Glance")).toBeTruthy();
    expect(screen.getByText("https://react.dev/learn/hooks")).toBeTruthy();
  });

  it("раскрывает правку файла как diff", () => {
    const edit = group({
      actions: [{
        id: "e1",
        name: "fs.edit",
        target: "src/App.tsx",
        status: "done",
        startedAt: 0,
        input: { path: "src/App.tsx", oldText: "const a = 1;", newText: "const a = 2;" },
        output: { ok: true },
      }],
    });
    render(<AgentActionGroup group={edit}/>);
    fireEvent.click(screen.getByText("Изменил src/App.tsx"));
    expect(screen.getByText("Точечная правка")).toBeTruthy();
    expect(screen.getAllByText("+1 · −1").length).toBeGreaterThan(0);
  });

  it("показывает пульс-кардиограмму у выполняющегося действия вместо крутящегося кружка", () => {
    const running = group({
      live: true,
      running: true,
      startedAt: Date.now() - 5000,
      actions: [{ id: "r1", name: "browser.runtime", target: "/", status: "running", startedAt: Date.now() - 5000, input: { path: "/" } }],
    });
    const { container } = render(<AgentActionGroup group={running}/>);
    const pulse = container.querySelector(".agent-feed-row-pulse");
    expect(pulse).toBeTruthy();
    expect(pulse?.querySelector(".pulse-trace")).toBeTruthy();
    expect(pulse?.getAttribute("aria-label")).toBe("Работает");
    expect(container.querySelector(".agent-feed-row-spin")).toBeNull();
  });

  it("показывает тикающий счётчик минут и секунд сразу, без многоточия", () => {
    render(<AgentActionGroup group={group({ live: true, running: true, startedAt: Date.now() - 65_000 })}/>);
    expect(screen.getByText("Работает 01:05")).toBeTruthy();
    expect(screen.queryByText("Работает…")).toBeNull();
  });

  it("показывает тикающую строку сразу после отправки, пока действий ещё нет", () => {
    const id = Date.now();
    const { container } = render(<AgentActionGroup group={group({ id: "pending-0", actions: [], media: [], live: true, running: true, startedAt: id })}/>);
    expect(container.querySelector(".agent-feed-title")?.textContent).toBe("Работает 00:00");
    expect(container.querySelector(".agent-feed-row")).toBeNull();
  });

  it("показывает действия раскрытой свёрнутой работы без второй кнопки и заголовка", () => {
    render(<AgentActionGroup group={group()} headless/>);
    expect(screen.queryByText("Работал 1 мин 5 с")).toBeNull();
    expect(screen.queryByText("Действия")).toBeNull();
    expect(screen.queryByRole("button", { name: /Работал/ })).toBeNull();
    expect(screen.getByText("Прочитал src/App.tsx")).toBeTruthy();
  });

  it("сворачивает всю группу по нажатию на заголовок", () => {
    const { container } = render(<AgentActionGroup group={group()}/>);
    fireEvent.click(screen.getByText("Работал 1 мин 5 с"));
    expect(screen.queryByText("Прочитал src/App.tsx")).toBeNull();
    expect(container.querySelector(".agent-feed-head")?.getAttribute("aria-expanded")).toBe("false");
  });

  it("показывает ревьюера отдельным действием с итогом", () => {
    const review = group({
      actions: [{
        id: "review-1",
        name: "agent.review",
        target: "",
        status: "failed",
        startedAt: 0,
        output: { verdict: "failed", summary: "Найдены замечания" },
      }],
    });
    render(<AgentActionGroup group={review}/>);
    expect(screen.getByText("Проверил изменения")).toBeTruthy();
    fireEvent.click(screen.getByText("Проверил изменения"));
    expect(screen.getByText("Ревью нашло замечания")).toBeTruthy();
    expect(screen.getAllByText("Найдены замечания").length).toBeGreaterThan(0);
  });
});

describe("FeedMediaCard", () => {
  it("показывает изображение и сворачивается по нажатию", () => {
    const { container } = render(<FeedMediaCard media={{ url: "https://storage.example/cat.png", path: "cat.png", prompt: "Кот в шляпе" }}/>);
    expect(screen.getByText("Сгенерированное изображение")).toBeTruthy();
    expect(screen.getByText("Кот в шляпе")).toBeTruthy();
    expect(container.querySelector("img")?.getAttribute("src")).toBe("https://storage.example/cat.png");
    fireEvent.click(screen.getByText("Сгенерированное изображение"));
    expect(container.querySelector("img")).toBeNull();
  });

  it("показывает видео с управлением и не оборачивает плеер в ссылку", () => {
    const { container } = render(<FeedMediaCard media={{ url: "https://storage.example/cat.mp4", path: "cat.mp4", prompt: "Кот идёт", kind: "video" }}/>);
    expect(screen.getByText("Сгенерированное видео")).toBeTruthy();
    const video = container.querySelector("video");
    expect(video?.getAttribute("src")).toBe("https://storage.example/cat.mp4");
    expect(video?.closest("a")).toBeNull();
    expect(screen.getByText("Открыть видео в новой вкладке")).toBeTruthy();
  });
});
