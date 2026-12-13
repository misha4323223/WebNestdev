import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PlanItem } from "../../lib/types";
import { PlanningSummary } from "./PlanningSummary";

const items: PlanItem[] = [
  { title: "Цель и аудитория", status: "pending", note: "лендинг B2C-продукта" },
  { title: "Структура страницы", status: "pending" },
];

describe("PlanningSummary", () => {
  it("переписывает шаг и сохраняет его детали", () => {
    const onChange = vi.fn();
    render(<PlanningSummary items={items} onChange={onChange}/>);
    fireEvent.click(screen.getAllByRole("button", { name: "Изменить этот шаг" })[0]!);
    fireEvent.change(screen.getByLabelText("Название шага"), { target: { value: "Цель, аудитория и оффер" } });
    fireEvent.click(screen.getByRole("button", { name: /Сохранить/ }));
    expect(onChange).toHaveBeenCalledWith([
      { title: "Цель, аудитория и оффер", status: "pending", note: "лендинг B2C-продукта" },
      { title: "Структура страницы", status: "pending" },
    ]);
  });

  it("добавляет новый шаг в конец", () => {
    const onChange = vi.fn();
    render(<PlanningSummary items={items} onChange={onChange}/>);
    fireEvent.click(screen.getByRole("button", { name: /Добавить шаг/ }));
    fireEvent.change(screen.getByLabelText("Название шага"), { target: { value: "Страница тарифов" } });
    fireEvent.change(screen.getByLabelText("Детали"), { target: { value: "три плана" } });
    fireEvent.click(screen.getByRole("button", { name: /Сохранить/ }));
    expect(onChange).toHaveBeenCalledWith([...items, { title: "Страница тарифов", status: "pending", note: "три плана" }]);
  });

  it("удаляет шаг и не даёт удалить последний", () => {
    const onChange = vi.fn();
    const { unmount } = render(<PlanningSummary items={items} onChange={onChange}/>);
    fireEvent.click(screen.getAllByRole("button", { name: "Удалить этот шаг" })[1]!);
    expect(onChange).toHaveBeenCalledWith([items[0]]);
    unmount();

    render(<PlanningSummary items={[items[0]!]} onChange={onChange}/>);
    expect((screen.getByRole("button", { name: "Удалить этот шаг" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("меняет порядок шагов", () => {
    const onChange = vi.fn();
    render(<PlanningSummary items={items} onChange={onChange}/>);
    fireEvent.click(screen.getAllByRole("button", { name: "Опустить ниже" })[0]!);
    expect(onChange).toHaveBeenCalledWith([items[1], items[0]]);
  });

  it("не сохраняет шаг без названия", () => {
    const onChange = vi.fn();
    render(<PlanningSummary items={items} onChange={onChange}/>);
    fireEvent.click(screen.getByRole("button", { name: /Добавить шаг/ }));
    expect((screen.getByRole("button", { name: /Сохранить/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });
});
