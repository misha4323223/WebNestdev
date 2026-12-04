import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./types";
import { INTERIM_MIN_CHARS, interimAnswerIndexes, stepSummary } from "./interim-answers";

const long = (tag: string) => tag + " " + "Готово: сделан экран, собрана сборка, проверка проходит. ".repeat(6);

describe("interimAnswerIndexes", () => {
  it("ответ, после которого в том же ходе был ещё один, — промежуточный", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Собери экран" },
      { role: "assistant", content: long("Первое готово.") },
      { role: "assistant", content: "Готово после проверки." },
    ];
    expect(interimAnswerIndexes(messages)).toEqual(new Set([1]));
  });

  it("ответ перед новым сообщением пользователя промежуточным не становится", () => {
    const messages: ChatMessage[] = [
      { role: "assistant", content: long("Ответ.") },
      { role: "user", content: "Спасибо" },
      { role: "assistant", content: "Дальше сделаю так." },
    ];
    expect(interimAnswerIndexes(messages).size).toBe(0);
  });

  it("короткая рабочая заметка не сворачивается", () => {
    const messages: ChatMessage[] = [
      { role: "assistant", content: "Сейчас посмотрю файл." },
      { role: "assistant", content: long("Готово.") },
    ];
    expect(INTERIM_MIN_CHARS).toBeGreaterThan("Сейчас посмотрю файл.".length);
    expect(interimAnswerIndexes(messages).size).toBe(0);
  });

  it("строка ошибки после ответа не делает его промежуточным", () => {
    const messages: ChatMessage[] = [
      { role: "assistant", content: long("Готово.") },
      { role: "assistant", content: "Ошибка: провайдер модели недоступен." },
    ];
    expect(interimAnswerIndexes(messages).size).toBe(0);
  });

  it("текст шага с инструментами без следующего ответа остаётся ответом", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Проверь" },
      { role: "assistant", content: long("Готово."), tool_calls: [{ id: "c1", name: "ui.render", arguments: {} }] },
    ];
    expect(interimAnswerIndexes(messages).size).toBe(0);
  });

  it("пустой ход с вызовом инструмента ничего не завершает", () => {
    const messages: ChatMessage[] = [
      { role: "assistant", content: "" },
      { role: "assistant", content: long("Готово.") },
    ];
    expect(interimAnswerIndexes(messages).size).toBe(0);
  });
});

describe("stepSummary", () => {
  it("берёт первую содержательную строку без markdown", () => {
    expect(stepSummary("## Итог\n\nВсё готово")).toBe("Итог");
    expect(stepSummary("- Сначала проверю типы")).toBe("Сначала проверю типы");
  });

  it("обрезает длинную строку по пределу", () => {
    const summary = stepSummary("а".repeat(200), 20);
    expect(summary.length).toBe(20);
    expect(summary.endsWith("…")).toBe(true);
  });
});
