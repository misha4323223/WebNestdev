import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";
import { MessageRow, type MessageRowHandlers, type MessageRowProps } from "./MessageRow";
import type { ChatMessage } from "../../lib/types";
import type { UiBlock } from "../../lib/ui-blocks";

function messageHandlers(overrides: Partial<MessageRowHandlers> = {}): RefObject<MessageRowHandlers> {
  return {
    current: {
      copyAnswer: vi.fn(),
      answerToTasks: vi.fn(),
      resendUserMessage: vi.fn(),
      editUserMessage: vi.fn(),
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
    copied: false,
    tasks: false,
    tasksBusy: false,
    jumped: false,
    rollbackBusy: false,
    chatUi: new Map<ChatMessage, UiBlock[]>(),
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

  it("показывает время работы один раз над окончательным ответом и не показывает размышления", () => {
    const { container } = render(<MessageRow {...rowProps({
      message: { role: "assistant", content: "Готово", reasoning: "думал" },
      workedMs: 65_000,
    })}/>);
    const worked = screen.getByText("Работал 1 мин 5 с");
    const text = container.querySelector(".message-text");
    expect(text?.textContent).toBe("Готово");
    expect(worked.compareDocumentPosition(text as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText("думал")).toBeNull();
    expect(container.querySelector(".thinking")).toBeNull();
  });

  it("показывает текст пользователя без разбора markdown", () => {
    const copyAnswer = vi.fn();
    const answerToTasks = vi.fn();
    const { container } = render(<MessageRow {...rowProps({
      message: { role: "assistant", content: "Промежуточный текст шага" },
      handlers: messageHandlers({ copyAnswer, answerToTasks }),
    })}/>);
    expect(screen.queryByText("Промежуточный ответ")).toBeNull();
    const copy = screen.getByTitle("Скопировать ответ целиком");
    fireEvent.click(copy);
    expect(copyAnswer).toHaveBeenCalledWith(0, "Промежуточный текст шага");
    expect(copy.textContent).toBe("");
    const tasks = screen.getByTitle("Добавить список из ответа в TASKS.md — агент прочитает его по запросу");
    expect(tasks.textContent).toBe("");
    fireEvent.click(tasks);
    expect(answerToTasks).toHaveBeenCalledWith(0, "Промежуточный текст шага");
    expect(container.querySelector(".message-interim")).toBeNull();
  });

  it("под сообщением пользователя показывает значки копировать, отправить ещё раз и редактировать", () => {
    const copyAnswer = vi.fn();
    const resendUserMessage = vi.fn();
    const editUserMessage = vi.fn();
    render(<MessageRow {...rowProps({
      message: { role: "user", content: "Сделай кнопку" },
      handlers: messageHandlers({ copyAnswer, resendUserMessage, editUserMessage }),
    })}/>);
    fireEvent.click(screen.getByRole("button", { name: "Скопировать сообщение" }));
    expect(copyAnswer).toHaveBeenCalledWith(0, "Сделай кнопку");
    fireEvent.click(screen.getByRole("button", { name: "Отправить сообщение ещё раз" }));
    expect(resendUserMessage).toHaveBeenCalledWith(0, "Сделай кнопку");
    fireEvent.click(screen.getByRole("button", { name: "Редактировать: вернуть текст в поле ввода" }));
    expect(editUserMessage).toHaveBeenCalledWith(0, "Сделай кнопку");
  });
});
