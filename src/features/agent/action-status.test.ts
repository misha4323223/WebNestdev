import { describe, expect, it } from "vitest";
import { actionStatusOf, actionTarget } from "./agent-activity";
import type { ChatMessage } from "../../lib/types";

describe("actionStatusOf", () => {
  it("обычный ответ считается выполненным", () => {
    expect(actionStatusOf({ ok: true, running: true })).toBe("done");
    expect(actionStatusOf(null)).toBe("done");
  });

  it("«не настроено» — пропуск, а не сбой", () => {
    // Так отвечает project.test, когда в проекте нет scripts.test.
    expect(actionStatusOf({ ok: false, status: "not_configured", reason: "нет тестов" })).toBe("skipped");
  });

  it("настоящая ошибка остаётся красной", () => {
    expect(actionStatusOf({ ok: false, error: "тесты упали" })).toBe("failed");
    expect(actionStatusOf({ ok: false, status: "failed" })).toBe("failed");
  });
});

describe("project.test в списке действий", () => {
  it("вместо служебного ключа changed видно число файлов", () => {
    expect(actionTarget("project.test", { changed: ["public/a.png", "src/b.ts"] })).not.toContain("changed");
    expect(actionTarget("project.test", { changed: ["public/a.png", "src/b.ts"] })).toContain("2");
  });

  it("без changed показывает выбранный скрипт", () => {
    expect(actionTarget("project.test", { script: "test:web" })).toBe("test:web");
  });
});

describe("сохранённая история", () => {
  it("пропуск не красит строку после перезагрузки", async () => {
    const { deriveActions } = await import("./agent-activity");
    const messages: ChatMessage[] = [
      { role: "assistant", content: "", tool_calls: [{ id: "call-1", name: "project.test", arguments: { changed: ["a.ts"] } }] },
      { role: "tool", content: JSON.stringify({ ok: false, status: "not_configured", reason: "нет тестов" }), tool_call_id: "call-1" },
    ];
    expect(deriveActions(messages)[0]?.status).toBe("skipped");
  });
});
