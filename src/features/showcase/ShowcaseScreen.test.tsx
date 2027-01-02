import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n/locale";

vi.mock("./SpeakerModel", () => ({ SpeakerModel: () => null }));
vi.mock("./CommunityShowcase", () => ({ CommunityShowcase: () => null }));

import { ShowcaseScreen } from "./ShowcaseScreen";

afterEach(() => setLocale("ru"));

describe("витрина переключает язык", () => {
  it("показывает русские примеры, затем английские после смены языка", () => {
    render(<ShowcaseScreen path="/showcase"/>);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Примеры сайтов и приложений, созданных нейросетью");
    expect(screen.getAllByRole("button", { name: "Русский" })[0]?.getAttribute("aria-pressed")).toBe("true");

    act(() => setLocale("en"));

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Websites and apps built with AI");
    expect(screen.getByText("Zerno — a coffee shop with character")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: /Project examples/ })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "English" })[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(document.body.textContent).not.toMatch(/[А-Яа-яЁё]/);

    act(() => setLocale("ru"));

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Примеры сайтов и приложений, созданных нейросетью");
    expect(screen.getByText("«Зерно» — кофейня с характером")).toBeTruthy();
  });
});
