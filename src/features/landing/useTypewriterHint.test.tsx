import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTypewriterHint } from "./useTypewriterHint";

describe("useTypewriterHint", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("печатает подсказку по символам, стирает и переходит к следующей", () => {
    vi.useFakeTimers();
    const hints = ["Привет", "Мир"];
    const { result } = renderHook(() => useTypewriterHint(hints));
    expect(result.current).toBe("");

    act(() => { vi.advanceTimersByTime(38); });
    expect(result.current).toBe("П");
    act(() => { vi.advanceTimersByTime(38 * 5); });
    expect(result.current).toBe("Привет");

    act(() => { vi.advanceTimersByTime(2400); });
    expect(result.current).toBe("Приве");
    act(() => { vi.advanceTimersByTime(16 * 6); });
    expect(result.current).toBe("");

    act(() => { vi.advanceTimersByTime(420 + 38); });
    expect(result.current).toBe("М");
  });

  it("молчит, пока выбран формат проекта", () => {
    vi.useFakeTimers();
    const hints = ["Привет"];
    const { result, rerender } = renderHook(
      ({ paused }) => useTypewriterHint(hints, paused),
      { initialProps: { paused: false } },
    );
    act(() => { vi.advanceTimersByTime(38 * 3); });
    expect(result.current).toBe("При");
    rerender({ paused: true });
    expect(result.current).toBe("");
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current).toBe("");
  });
});
