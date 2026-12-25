import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { UiBlock } from "../../../lib/ui-blocks";
import { UiBlocks } from "./UiBlocks";

describe("UiBlocks", () => {
  it("отправляет выбор, запирает блок с пульсом и сворачивает его после ответа", () => {
    const onAction = vi.fn();
    const blocks: UiBlock[] = [{
      type: "choice",
      title: "Стек",
      description: "Что взять за основу",
      options: [
        { label: "React", description: "Компоненты и Vite", prompt: "Сделай на React + Vite" },
        { label: "Vue", prompt: "Сделай на Vue" },
      ],
    }];
    const { container, rerender } = render(<UiBlocks blocks={blocks} projectId="p1" busy={false} onAction={onAction}/>);
    fireEvent.click(screen.getByRole("button", { name: /React/ }));
    expect(onAction).toHaveBeenCalledWith("Сделай на React + Vite");
    const chosen = container.querySelector(".ui-choice-option.is-sending");
    expect(chosen?.textContent).toContain("React");
    expect(chosen?.querySelector(".pulse-trace")).toBeTruthy();
    expect(container.querySelectorAll(".ui-choice-option:disabled").length).toBe(2);

    rerender(<UiBlocks blocks={blocks} projectId="p1" busy onAction={onAction}/>);
    expect(container.querySelector(".ui-choice-option.is-sending .pulse-trace")).toBeTruthy();
    rerender(<UiBlocks blocks={blocks} projectId="p1" busy={false} onAction={onAction}/>);

    expect(container.querySelector(".ui-choice")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Выбрано:");
    expect(screen.getByRole("status").textContent).toContain("React");
  });

  it("отправляет множественный выбор и сворачивает его в список выбранного", () => {
    const onAction = vi.fn();
    const blocks: UiBlock[] = [{
      type: "choice",
      title: "Что улучшить?",
      multiple: true,
      options: [
        { label: "Скорость", prompt: "Ускорь загрузку" },
        { label: "Тексты", prompt: "Улучши тексты" },
      ],
    }];
    const { container, rerender } = render(<UiBlocks blocks={blocks} projectId="p1" busy={false} onAction={onAction}/>);
    fireEvent.click(screen.getByRole("button", { name: "Скорость" }));
    fireEvent.click(screen.getByRole("button", { name: "Тексты" }));
    fireEvent.click(screen.getByRole("button", { name: "Продолжить" }));
    expect(onAction).toHaveBeenCalledWith(expect.stringContaining("Ускорь загрузку"));
    const submit = container.querySelector(".ui-choice .ui-block-submit.is-sending");
    expect(submit?.querySelector(".pulse-trace")).toBeTruthy();
    expect(container.querySelectorAll(".ui-choice-option:disabled").length).toBe(2);

    rerender(<UiBlocks blocks={blocks} projectId="p1" busy onAction={onAction}/>);
    rerender(<UiBlocks blocks={blocks} projectId="p1" busy={false} onAction={onAction}/>);
    expect(screen.getByRole("status").textContent).toContain("Выбрано:");
    expect(screen.getByRole("status").textContent).toContain("Скорость, Тексты");
  });

  it("собирает значения формы в запрос и не отправляет пустую обязательную форму", () => {
    const onAction = vi.fn();
    const blocks: UiBlock[] = [{
      type: "form",
      title: "Бриф",
      submitPrompt: "Создай проект по брифу",
      fields: [
        { name: "project_name", label: "Название", required: true },
        { name: "notes", label: "Пожелания", type: "textarea" },
      ],
    }];
    const { container, rerender } = render(<UiBlocks blocks={blocks} projectId="p1" busy={false} onAction={onAction}/>);
    fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Название");

    fireEvent.change(screen.getByLabelText(/Название/), { target: { value: "Nest" } });
    fireEvent.change(screen.getByLabelText(/Пожелания/), { target: { value: "Тёмная тема" } });
    fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
    expect(onAction).toHaveBeenCalledWith("Создай проект по брифу\n- Название: Nest\n- Пожелания: Тёмная тема");
    expect(container.querySelector(".ui-form .ui-block-submit.is-sending .pulse-trace")).toBeTruthy();
    expect(container.querySelectorAll(".ui-form input:disabled, .ui-form textarea:disabled").length).toBe(2);

    rerender(<UiBlocks blocks={blocks} projectId="p1" busy onAction={onAction}/>);
    rerender(<UiBlocks blocks={blocks} projectId="p1" busy={false} onAction={onAction}/>);
    expect(container.querySelector(".ui-form")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Отправлено:");
    expect(screen.getByRole("status").textContent).toContain("Бриф");
  });

  it("показывает не больше четырёх быстрых команд, запирает блок и сворачивает после ответа", () => {
    const onAction = vi.fn();
    const blocks: UiBlock[] = [{
      type: "actions",
      title: "Что сделать дальше?",
      description: "Быстрые команды под ответом",
      actions: [
        { label: "Добавить отзывы", prompt: "Добавь отзывы гостей" },
        { label: "Поменять палитру", prompt: "Сделай палитру теплее", variant: "secondary" },
        { label: "Показать на телефоне", prompt: "Покажи на телефоне" },
        { label: "Опубликовать сайт", prompt: "Опубликуй сайт" },
        { label: "Пятая команда", prompt: "Пятая" },
        { label: "Шестая команда", prompt: "Шестая" },
      ],
    }];
    const { container, rerender } = render(<UiBlocks blocks={blocks} projectId="p1" busy={false} onAction={onAction}/>);
    expect(screen.queryByText("Что сделать дальше?")).toBeNull();
    expect(screen.queryByText("Быстрые команды под ответом")).toBeNull();
    expect(container.querySelectorAll(".ui-actions .ui-block-submit").length).toBe(4);
    expect(screen.queryByRole("button", { name: "Пятая команда" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Шестая команда" })).toBeNull();
    expect(container.querySelectorAll(".ui-actions .ui-action-arrow").length).toBe(4);

    fireEvent.click(screen.getByRole("button", { name: "Добавить отзывы" }));
    expect(onAction).toHaveBeenCalledWith("Добавь отзывы гостей");
    const sending = container.querySelector(".ui-actions .ui-block-submit.is-sending");
    expect(sending?.textContent).toContain("Добавить отзывы");
    expect(sending?.querySelector(".pulse-trace")).toBeTruthy();
    expect(container.querySelectorAll(".ui-actions .ui-block-submit:disabled").length).toBe(4);
    fireEvent.click(screen.getByRole("button", { name: "Поменять палитру" }));
    expect(onAction).toHaveBeenCalledTimes(1);

    rerender(<UiBlocks blocks={blocks} projectId="p1" busy onAction={onAction}/>);
    rerender(<UiBlocks blocks={blocks} projectId="p1" busy={false} onAction={onAction}/>);
    expect(container.querySelector(".ui-actions")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Отправлено:");
    expect(screen.getByRole("status").textContent).toContain("Добавить отзывы");
  });

  it("отправляет чек-лист с пульсом и сворачивает его после ответа", () => {
    const onAction = vi.fn();
    const blocks: UiBlock[] = [{
      type: "checklist",
      title: "Что готово к запуску?",
      items: [
        { label: "Первый экран", checked: true },
        { label: "Форма брони" },
        { label: "Мобильный вид" },
      ],
      submitLabel: "Отправить список",
    }];
    const { container, rerender } = render(<UiBlocks blocks={blocks} projectId="p1" busy={false} onAction={onAction}/>);
    fireEvent.click(screen.getByRole("button", { name: /Форма брони/ }));
    fireEvent.click(screen.getByRole("button", { name: "Отправить список" }));
    expect(onAction).toHaveBeenCalledWith(expect.stringContaining("Форма брони"));
    expect(container.querySelector(".ui-checklist .ui-block-submit.is-sending .pulse-trace")).toBeTruthy();
    expect(container.querySelectorAll(".ui-checklist-item:disabled").length).toBe(3);

    rerender(<UiBlocks blocks={blocks} projectId="p1" busy onAction={onAction}/>);
    rerender(<UiBlocks blocks={blocks} projectId="p1" busy={false} onAction={onAction}/>);
    expect(container.querySelector(".ui-checklist")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Отправлено:");
    expect(screen.getByRole("status").textContent).toContain("Первый экран, Форма брони");
  });

  it("рисует chart, table, diff и preview без исполнения разметки", () => {
    const onAction = vi.fn();
    const blocks: UiBlock[] = [
      { type: "chart", title: "Метрики", labels: ["A", "B"], series: [{ label: "Визиты", values: [1, 2] }] },
      { type: "table", title: "Сравнение", columns: ["Пункт", "Статус"], rows: [["Сборка", "ok"]] },
      { type: "diff", title: "Правка", path: "src/a.ts", before: "const a = 1;", after: "const a = 2;" },
      { type: "preview", title: "Экраны", images: [{ label: "Desktop", path: ".webnestdev/screenshots/desktop.png" }] },
    ];
    const { container } = render(<UiBlocks blocks={blocks} projectId="p1" onAction={onAction}/>);
    expect(screen.getByRole("img", { name: "Метрики" })).toBeTruthy();
    expect(container.querySelector(".ui-table")?.textContent).toContain("Сборка");
    expect(container.querySelector(".ui-diff")?.textContent).toContain("const a = 2;");
    expect(container.querySelector(".ui-preview")?.textContent).toContain("Desktop");
    expect(container.querySelector(".ui-diff-code")?.textContent).toContain("+const a = 2;");
    expect(container.querySelector(".ui-outcome")).toBeNull();
    expect(onAction).not.toHaveBeenCalled();
  });
});
