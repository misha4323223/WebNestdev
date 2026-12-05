import { describe, expect, it } from "vitest";
import { ruDateToIso } from "./ru-date";

describe("ruDateToIso", () => {
  it("переводит дату из данных в ISO", () => {
    expect(ruDateToIso("29 ноября 2026")).toBe("2026-11-29");
    expect(ruDateToIso("5 мая 2026 г.")).toBe("2026-05-05");
  });

  it("не выдумывает дату, если строка не в том формате", () => {
    expect(ruDateToIso("")).toBeNull();
    expect(ruDateToIso("2026-11-29")).toBeNull();
    expect(ruDateToIso("29 ноября")).toBeNull();
    expect(ruDateToIso("29 ноября 2026, 17:20 UTC")).toBe("2026-11-29");
  });
});
