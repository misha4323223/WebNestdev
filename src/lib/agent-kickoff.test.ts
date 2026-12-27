import { describe, expect, it } from "vitest";
import { ideaKickoff, publicUserMessage, transcriptMessages } from "./agent-kickoff";
import type { ChatMessage } from "./types";

describe("agent-kickoff", () => {
  it("прячет сырой ход планирования перед карточкой утверждённого плана", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Быстрый старт: Сайты → «Лендинг».\n\nЗадача: сделать лендинг." },
      { role: "assistant", content: "", tool_calls: [{ id: "q1", name: "question.ask", arguments: {} }] },
      { role: "tool", content: "{}", tool_call_id: "q1" },
      { role: "assistant", content: "План проекта собран — все семь пунктов ждут разработки.\n\nЧто за продукт: ..." },
      { role: "user", content: "План утверждён. Переключаюсь в режим разработчика.\n\n1. Цель и аудитория" },
      { role: "assistant", content: "Начинаю с первого пункта." },
    ];
    const shown = transcriptMessages(messages);
    expect(shown.map(message => message.role)).toEqual(["user", "user", "assistant"]);
    expect(shown[0]?.content).toContain("Быстрый старт");
    expect(shown[1]?.content).toContain("План утверждён");
    expect(shown[2]?.content).toBe("Начинаю с первого пункта.");
  });

  it("не прячет ответы ассистента в обычной переписке без утверждения плана", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Сделай кнопку" },
      { role: "assistant", content: "Готово" },
      { role: "user", content: "Добавь тень" },
      { role: "assistant", content: "Добавил" },
    ];
    expect(transcriptMessages(messages)).toHaveLength(4);
  });

  it("не показывает человеку инструкции планировщика в его идее", () => {
    const shown = publicUserMessage(ideaKickoff("Сайт для кофейни"));
    expect(shown.text).toBe("Сайт для кофейни");
    expect(shown.text).not.toContain("первый запрос");
    expect(shown.internal).toBe(false);
  });

  it("оставляет короткую подпись шаблона на домашней", () => {
    const shown = publicUserMessage("Быстрый старт: Сайты → «Лендинг».\n\nЗадача: сделать лендинг.\n\nЭто первый запрос по новому проекту. Сейчас нужен только план: не изучай файлы.");
    expect(shown.text).toBe("Шаблон «Лендинг»");
    expect(shown.internal).toBe(true);
  });

  it("прячет селектор, координаты и снимок задачи из канваса и оставляет только просьбу", () => {
    const prompt = [
      "Задача из канваса предпросмотра: пользователь выделил элемент на живой странице.",
      "Страница: / · окно 1280×800",
      "Селектор: section.hero > button.cta",
      "Место на экране: x=40, y=120, 180×44",
      "Скриншот участка: .webnestdev/screenshots/canvas-1.png (можно открыть через image.view)",
      "",
      "Что сделать: Сделай кнопку крупнее",
    ].join("\n");
    const shown = publicUserMessage(prompt);
    expect(shown.text).toBe("Сделай кнопку крупнее");
    expect(shown.internal).toBe(false);
    expect(shown.attachments).toEqual([]);
    expect(shown.text).not.toContain("Селектор");
    expect(shown.text).not.toContain("Скриншот");
  });

  it("без просьбы задача из канваса показывает текст по умолчанию", () => {
    const full = publicUserMessage("Задача из канваса предпросмотра: пользователь выделил элемент.\n\nЧто сделать:   ");
    expect(full.text).toBe("Исправь выделенное место.");
    const cut = publicUserMessage("Задача из канваса предпросмотра: пользователь выделил…");
    expect(cut.text).toBe("Исправь выделенное место.");
  });
});
