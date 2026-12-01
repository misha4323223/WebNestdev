import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./types";
import type { UiBlock } from "./ui-blocks";
import { handOverUiBlocks } from "./ui-handover";

const choice: UiBlock = {
  type: "choice",
  title: "Что дальше",
  options: [{ label: "Опубликовать", prompt: "Опубликуй сайт" }],
};

const answer: ChatMessage = { role: "assistant", content: "Готово: экран собран." };

describe("handOverUiBlocks", () => {
  it("переносит карточки в последний ответ агента", () => {
    const messages = handOverUiBlocks([{ role: "user", content: "Сделай" }, answer], [choice]);
    expect(messages[1].uiBlocks).toEqual([choice]);
    expect(messages[0].uiBlocks).toBeUndefined();
  });

  it("не дублирует карточку, которую уже перенесли", () => {
    const once = handOverUiBlocks([answer], [choice]);
    expect(handOverUiBlocks(once, [choice])[0].uiBlocks).toEqual([choice]);
  });

  it("без ответа агента оставляет историю как есть", () => {
    const messages: ChatMessage[] = [{ role: "user", content: "Сделай" }];
    expect(handOverUiBlocks(messages, [choice])).toBe(messages);
  });

  it("пустой список блоков ничего не меняет", () => {
    const messages: ChatMessage[] = [answer];
    expect(handOverUiBlocks(messages, [])).toBe(messages);
  });
});
