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
      toggleWorked: vi.fn(),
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

  it("показывает время работы один раз и не показывает размышления", () => {
    const { container } = render(<MessageRow {...rowProps({
      message: { role: "assistant", content: "Готово", reasoning: "думал" },
      workedMs: 65_000,
    })}/>);
    expect(screen.getByText("Работал 1 мин 5 с")).toBeTruthy();
    expect(container.querySelector(".message-content .message-worked")).toBeTruthy();
    expect(container.querySelector(".message-text")?.textContent).toBe("Готово");
    expect(screen.queryByText("думал")).toBeNull();
    expect(container.querySelector(".thinking")).toBeNull();
  });

  it("сворачивает и раскрывает работу по кнопке «Работал»", () => {
    const toggleWorked = vi.fn();
    const props = (workedOpen: boolean): MessageRowProps => rowProps({
      message: { role: "assistant", content: "Готово" },
      workedMs: 65_000,
      workedToggle: true,
      workedOpen,
      handlers: messageHandlers({ toggleWorked }),
    });
    const { rerender } = render(<MessageRow {...props(false)}/>);
    const button = screen.getByRole("button", { name: /Работал 1 мин 5 с/ });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(toggleWorked).toHaveBeenCalledWith(0);
    rerender(<MessageRow {...props(true)}/>);
    expect(screen.getByRole("button", { name: /Работал 1 мин 5 с/ }).getAttribute("aria-expanded")).toBe("true");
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
    const tasks = screen.getByTitle("Добавить список из ответа в TASKS.md — агент прочитает его по запросу");
    expect(tasks.textContent).toContain("В задачи");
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

  it("показывает задачу из канваса только просьбой, а контекст оставляет для агента", () => {
    const copyAnswer = vi.fn();
    const resendUserMessage = vi.fn();
    const editUserMessage = vi.fn();
    const raw = [
      "Задача из канваса предпросмотра: пользователь выделил элемент на живой странице.",
      "Страница: / · окно 1280×800",
      "Селектор: section.hero > button.cta",
      "Место на экране: x=40, y=120, 180×44",
      "Скриншот участка: .webnestdev/screenshots/canvas-1.png (можно открыть через image.view)",
      "",
      "Что сделать: Сделай кнопку крупнее",
    ].join("\n");
    const { container } = render(<MessageRow {...rowProps({
      message: { role: "user", content: raw },
      handlers: messageHandlers({ copyAnswer, resendUserMessage, editUserMessage }),
    })}/>);
    expect(screen.getByText("Сделай кнопку крупнее")).toBeTruthy();
    expect(container.textContent).not.toContain("Селектор");
    expect(container.textContent).not.toContain("Скриншот");
    fireEvent.click(screen.getByRole("button", { name: "Скопировать сообщение" }));
    expect(copyAnswer).toHaveBeenCalledWith(0, "Сделай кнопку крупнее");
    fireEvent.click(screen.getByRole("button", { name: "Отправить сообщение ещё раз" }));
    expect(resendUserMessage).toHaveBeenCalledWith(0, raw);
    fireEvent.click(screen.getByRole("button", { name: "Редактировать: вернуть текст в поле ввода" }));
    expect(editUserMessage).toHaveBeenCalledWith(0, raw);
  });
});
