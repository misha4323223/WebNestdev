import { describe, expect, it } from "vitest";
import { composerKeyAction } from "./composer-keys";

const enter = { key: "Enter" };

describe("клавиша Enter в поле ввода чата", () => {
  it("на десктопе отправляет сообщение", () => {
    expect(composerKeyAction(enter, false)).toBe("send");
  });

  it("на телефоне переносит строку, а не отправляет", () => {
    expect(composerKeyAction(enter, true)).toBe("newline");
  });

  it("Shift+Enter переносит строку на любом устройстве", () => {
    expect(composerKeyAction({ ...enter, shiftKey: true }, false)).toBe("newline");
    expect(composerKeyAction({ ...enter, shiftKey: true }, true)).toBe("newline");
  });

  it("ввод через подсказки клавиатуры не отправляет", () => {
    expect(composerKeyAction({ ...enter, isComposing: true }, false)).toBeNull();
  });

  it("другие клавиши ничего не меняют", () => {
    expect(composerKeyAction({ key: "a" }, true)).toBeNull();
    expect(composerKeyAction({ key: "a" }, false)).toBeNull();
  });
});
