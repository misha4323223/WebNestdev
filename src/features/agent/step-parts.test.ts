import { describe, expect, it } from "vitest";
import { stepParts } from "./step-parts";

describe("stepParts", () => {
  it("берёт готовые части шага, не разбирая заголовок", () => {
    expect(stepParts({ title: "Step 3 — whatever", step: 3, label: "чтение файла", repeats: 2 })).toEqual({
      index: "3",
      label: "чтение файла",
      repeats: 2,
    });
  });

  it("подставляет ноль повторов, если их не передали", () => {
    expect(stepParts({ title: "Шаг 7 · ответ", step: 7, label: "ответ" })).toEqual({
      index: "7",
      label: "ответ",
      repeats: 0,
    });
  });

  it("разбирает старый русский заголовок как запасной путь", () => {
    expect(stepParts({ title: "Шаг 4 · команда +1" })).toEqual({
      index: "4",
      label: "команда",
      repeats: 1,
    });
  });

  it("незнакомый заголовок не теряется", () => {
    expect(stepParts({ title: "Шаг 5" })).toBeNull();
  });
});
