import { describe, expect, it } from "vitest";
import {
  formatLatency,
  historyBars,
  overallLevel,
  parseHistory,
  trimHistory,
  uptimePercent,
  type StatusCheck,
} from "./status-model";

const ok = { ok: true, ms: 120 };
const fail = { ok: false, ms: null };

describe("status model", () => {
  it("складывает общее состояние из двух проверок", () => {
    expect(overallLevel(null, null)).toBe("checking");
    expect(overallLevel(ok, ok)).toBe("ok");
    expect(overallLevel(ok, fail)).toBe("degraded");
    expect(overallLevel(fail, ok)).toBe("down");
  });

  it("считает доступность и отбрасывает старые и битые записи", () => {
    const now = Date.UTC(2026, 11, 26, 12, 0, 0);
    const list: StatusCheck[] = [
      { at: now - 60_000, health: ok, ready: fail },
      { at: now - 120_000, health: ok, ready: ok },
      { at: now - 25 * 60 * 60_000, health: fail, ready: fail },
    ];
    expect(trimHistory(list, now)).toHaveLength(2);
    expect(uptimePercent(trimHistory(list, now), "health")).toBe(100);
    expect(uptimePercent(trimHistory(list, now), "ready")).toBe(50);
    expect(uptimePercent([], "health")).toBeNull();
    const parsed = parseHistory(JSON.stringify([...list, { at: "bad" }, null]), now);
    expect(parsed).toHaveLength(2);
    expect(parseHistory("{oops", now)).toEqual([]);
  });

  it("рисует 24 столбика и берёт худшее состояние часа", () => {
    const now = Date.UTC(2026, 11, 26, 12, 15, 0);
    const list: StatusCheck[] = [
      { at: now - 60 * 60_000, health: ok, ready: ok },
      { at: now - 50 * 60_000, health: fail, ready: ok },
      { at: now, health: ok, ready: fail },
    ];
    const bars = historyBars(list, now);
    expect(bars).toHaveLength(24);
    expect(bars[23].state).toBe("degraded");
    expect(bars[22].state).toBe("down");
    expect(bars[0].state).toBe("none");
  });

  it("форматирует задержку по-русски", () => {
    expect(formatLatency(120)).toBe("120 мс");
    expect(formatLatency(1250)).toBe("1,3 с");
    expect(formatLatency(null)).toBe("—");
  });
});
