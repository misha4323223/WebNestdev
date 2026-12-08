import { afterEach, describe, expect, it } from "vitest";
import { getLocale, setLocale } from "./locale";
import { formatDate, formatNumber } from "./format";
import { pluralFor, t, translateFor } from "./translate";

afterEach(() => setLocale("ru"));

describe("перевод", () => {
  it("берёт строку выбранного языка и подставляет параметры", () => {
    expect(translateFor("ru", "layout.sidebar.newChat")).toBe("Новый чат");
    expect(translateFor("en", "layout.sidebar.newChat")).toBe("New chat");
    expect(translateFor("en", "layout.topbar.githubUnpushed", { count: 2 })).toBe(" · not pushed: 2");
  });

  it("неизвестный параметр остаётся в строке, а не превращается в undefined", () => {
    expect(translateFor("ru", "layout.topbar.githubUnpushed", {})).toBe(" · не отправлено: {count}");
  });

  it("смена языка видна общему t() и не сбрасывает выбор до перезагрузки", () => {
    setLocale("en");
    expect(getLocale()).toBe("en");
    expect(t("layout.sidebar.newChat")).toBe("New chat");
    setLocale("ru");
    expect(t("layout.sidebar.newChat")).toBe("Новый чат");
  });

  it("непереведённая строка падает обратно на русский, а не показывает ключ", () => {
    // Ключ, которого нет в английском словаре, но есть в русском — этим живёт второй этап перевода.
    expect(translateFor("en", "common.checkingSession")).toBe("Checking your session");
    expect(translateFor("en", "layout.sidebar.chatsLabel")).toBe("Project chats");
  });
});

describe("множественное число", () => {
  it("русские формы по правилам языка: 1 точка, 2 точки, 5 точек", () => {
    expect(pluralFor("ru", "layout.topbar.points", 1)).toBe("1 точка");
    expect(pluralFor("ru", "layout.topbar.points", 3)).toBe("3 точки");
    expect(pluralFor("ru", "layout.topbar.points", 11)).toBe("11 точек");
    expect(pluralFor("ru", "layout.topbar.points", 21)).toBe("21 точка");
  });

  it("английские формы: point/points", () => {
    expect(pluralFor("en", "layout.topbar.points", 1)).toBe("1 point");
    expect(pluralFor("en", "layout.topbar.points", 3)).toBe("3 points");
    expect(pluralFor("en", "layout.topbar.points", 11)).toBe("11 points");
  });
});

describe("форматирование", () => {
  it("дата и число идут по выбранной локали", () => {
    const value = "2026-12-08T10:30:00Z";
    expect(formatDate(value, { day: "numeric", month: "long", year: "numeric" }, "ru")).toBe("8 декабря 2026 г.");
    expect(formatDate(value, { day: "numeric", month: "long", year: "numeric" }, "en")).toBe("December 8, 2026");
        // В русской локали разделитель разрядов — неразрывный пробел, в английской — запятая.
    expect(formatNumber(12345, {}, "ru").replace(/[\u00A0\u202F\u2009]/g, " ")).toBe("12 345");
    expect(formatNumber(12345, {}, "en")).toBe("12,345");
  });

  it("пустая или битая дата — пустая строка, а не Invalid Date", () => {
    expect(formatDate(null, {}, "ru")).toBe("");
    expect(formatDate("не дата", {}, "en")).toBe("");
  });
});
