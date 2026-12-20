import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CommunityShowcaseEntry } from "../../lib/showcase-api";

const { getCommunityShowcase } = vi.hoisted(() => ({ getCommunityShowcase: vi.fn() }));

vi.mock("../../lib/showcase-api", () => ({
  getCommunityShowcase: () => getCommunityShowcase(),
}));

import { CommunityShowcase } from "./CommunityShowcase";

const entry: CommunityShowcaseEntry = {
  siteId: "site-1",
  title: "Кофейня «Утро»",
  summary: "Сайт городской кофейни с меню и бронью.",
  category: "site",
  authorName: "Анна",
  coverUrl: "",
  url: "https://utro.nestdev.ru",
  updatedAt: "2026-12-20T10:00:00.000Z",
};

describe("блок «Создано в NestDev»", () => {
  beforeEach(() => {
    getCommunityShowcase.mockReset();
  });

  it("не показывается, когда проектов нет", async () => {
    getCommunityShowcase.mockResolvedValue([]);
    const { container } = render(<CommunityShowcase/>);
    await waitFor(() => expect(getCommunityShowcase).toHaveBeenCalled());
    expect(container.querySelector(".showcase-community")).toBeNull();
  });

  it("появляется с первым проектом и не показывает счётчик проектов", async () => {
    getCommunityShowcase.mockResolvedValue([entry]);
    const { container } = render(<CommunityShowcase/>);
    expect(container.querySelector(".showcase-community")).toBeNull();
    expect(await screen.findByText("Кофейня «Утро»")).toBeTruthy();
    expect(container.querySelector(".showcase-community")).toBeTruthy();
    expect(container.querySelector(".showcase-community-count")).toBeNull();
    expect(container.textContent).not.toMatch(/\d+\s*проект/i);
  });
});
