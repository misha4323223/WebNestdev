import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { ErrorBoundary } from "./ErrorBoundary";

function Broken(): ReactNode {
  throw new Error("boom");
}

describe("ErrorBoundary", () => {
  it("показывает экран ошибки вместо белой страницы и даёт перезагрузить", () => {
    // React ожидаемо пишет ошибку в консоль: для теста это шум, а не проверка.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <ErrorBoundary>
          <Broken />
        </ErrorBoundary>,
      );

      expect(screen.getByRole("alert")).toBeTruthy();
      expect(screen.getByText("Экран не открылся")).toBeTruthy();
      expect(screen.getByText(/Перед обновлением убедитесь, что важные изменения в проекте сохранены/)).toBeTruthy();
      expect(screen.getByText("boom")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Обновить страницу" })).toBeTruthy();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("не мешает нормальному рендеру", () => {
    render(
      <ErrorBoundary>
        <p>приложение</p>
      </ErrorBoundary>,
    );

    expect(screen.getByText("приложение")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
