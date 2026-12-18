import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";
import { MessageRow, type MessageRowHandlers, type MessageRowProps } from "./MessageRow";
import type { ChatImage } from "./agent-activity";
import type { ChatMessage } from "../../lib/types";
import type { UiBlock } from "../../lib/ui-blocks";

function messageHandlers(overrides: Partial<MessageRowHandlers> = {}): RefObject<MessageRowHandlers> {
  return {
    current: {
      copyAnswer: vi.fn(),
      answerToTasks: vi.fn(),
      toggleInterim: vi.fn(),
      sendUiAction: vi.fn(),
      prepareRollback: vi.fn(),
      rollbackChanges: vi.fn(),
      cancelRollback: vi.fn(),
      ...overrides,
    },
  };
}

function rowProps(overrides: Partial<MessageRowProps> = {}): MessageRowProps {
  return {
    message: { role: "user", content: "Сделай кнопку" },
    index: 0,
    live: false,
    covered: false,
    interim: false,
    expanded: false,
    copied: false,
    tasks: false,
    tasksBusy: false,
    jumped: false,
    rollbackBusy: false,
    chatImages: new Map<ChatMessage, ChatImage[]>(),
    chatUi: new Map<ChatMessage, UiBlock[]>(),
    liveImages: [],
    projectId: "p1",
    running: false,
    handlers: messageHandlers(),
    ...overrides,
  };
}

describe("MessageRow", () => {
  it("показывает текст пользователя без разбора markdown", () => {
    render(<MessageRow {...rowProps()}/>);
    expect(screen.getByText("Сделай кнопку")).toBeTruthy();
  });

  it("показывает утверждение плана карточкой с шагами, а не репликой пользователя", () => {
    const { container } = render(<MessageRow {...rowProps({
      message: { role: "user", content: "План утверждён. Переключаюсь в режим разработчика: выполни план.\n\n1. Цель и аудитория — лендинг B2C\n2. Структура страницы" },
    })}/>);
    expect(container.querySelector(".message-row.user")).toBe(null);
    const card = container.querySelector(".plan-approved-card");
    expect(card).toBeTruthy();
    expect(card?.textContent).toContain("Начинаю разработку");
    expect(card?.textContent).toContain("Цель и аудитория");
    expect(card?.textContent).toContain("лендинг B2C");
    expect(card?.textContent).toContain("Структура страницы");
  });

  it("разбирает ответ агента как markdown", () => {
    const { container } = render(<MessageRow {...rowProps({ message: { role: "assistant", content: "**готово**" } })}/>);
    expect(container.querySelector("strong")?.textContent).toBe("готово");
  });

  it("скрывает пустой ход ассистента без размышления, блоков и карточки", () => {
    const { container } = render(<MessageRow {...rowProps({ message: { role: "assistant", content: "  " } })}/>);
    expect(container.firstChild).toBe(null);
  });

  it("оставляет живой ход, даже пока текста ответа нет", () => {
    const { container } = render(<MessageRow {...rowProps({ message: { role: "assistant", content: "" }, live: true })}/>);
    expect(container.querySelector(".message-row")).toBeTruthy();
  });

  it("отдаёт текст ответа обработчику копирования", () => {
    const copyAnswer = vi.fn();
    const { container } = render(<MessageRow {...rowProps({
      message: { role: "assistant", content: "готово" },
      handlers: messageHandlers({ copyAnswer }),
    })}/>);
    const button = container.querySelector(".message-actions button");
    expect(button).toBeTruthy();
    fireEvent.click(button as HTMLElement);
    expect(copyAnswer).toHaveBeenCalledWith(0, "готово");
  });
});
