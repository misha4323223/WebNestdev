import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../lib/i18n/locale";
import { LandingPageScreen } from "./LandingPageScreen";

afterEach(() => setLocale("ru"));

describe("посадочная страница переключает язык", () => {
  it("показывает русский текст, затем английский после смены языка, и возвращается обратно", () => {
    render(<LandingPageScreen path="/ai-ide"/>);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Облачная IDE");
    expect(screen.getAllByRole("button", { name: "Русский" })[0]?.getAttribute("aria-pressed")).toBe("true");

    act(() => setLocale("en"));

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Cloud IDE with an AI agent for fullstack development and vibe coding");
    expect(screen.getByText("What NestDev gives you")).toBeTruthy();
    expect(screen.getByText("Can I work on a project with other people?")).toBeTruthy();
    expect(screen.getAllByText("Create a project").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "English" })[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(document.body.textContent).not.toMatch(/[А-Яа-яЁё]/);

    act(() => setLocale("ru"));

    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Облачная IDE");
    expect(screen.getByText("Что даёт NestDev")).toBeTruthy();
  });
});
