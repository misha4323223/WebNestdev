import test from "node:test";
import assert from "node:assert/strict";
import { canvasSelectionSchema, normalizeCanvasSelection, sanitizeCanvasPath } from "./selection.js";

function rawSelection(overrides: Record<string, unknown> = {}) {
  return {
    kind: "element" as const,
    label: "  button.cta   «Купить» ",
    selector: "section.hero > button.cta",
    text: "Купить",
    html: "<button class=\"cta\">Купить</button>",
    styles: "цвет rgb(0, 0, 0), фон rgb(1, 2, 3)",
    rect: { x: -50, y: -10, width: 5000, height: 5000 },
    page: { path: "/about?from=canvas", search: "", scrollX: 0, scrollY: 120, width: 1280, height: 800 },
    elements: [],
    ...overrides,
  };
}

test("выделение приводится к окну страницы, путь остаётся относительным", () => {
  const parsed = canvasSelectionSchema.parse(rawSelection());
  const selection = normalizeCanvasSelection(parsed);
  assert.equal(selection.kind, "element");
  assert.equal(selection.label, "button.cta «Купить»");
  assert.deepEqual(selection.rect, { x: 0, y: 0, width: 1280, height: 800 });
  assert.equal(selection.page.path, "/about");
  assert.equal(selection.page.search, "?from=canvas");
  assert.equal(selection.page.scrollY, 120);
});

test("абсолютный адрес и якорь в пути не проходят в задачу", () => {
  assert.deepEqual(sanitizeCanvasPath("https://evil.test/steal"), { path: "/", search: "" });
  assert.deepEqual(sanitizeCanvasPath("/pricing#plans"), { path: "/pricing", search: "" });
  assert.deepEqual(sanitizeCanvasPath("catalog?page=2"), { path: "/catalog", search: "?page=2" });
  const parsed = canvasSelectionSchema.parse(rawSelection({
    page: { path: "https://evil.test/x", search: "?a=1", scrollX: 0, scrollY: 0, width: 390, height: 844 },
  }));
  const selection = normalizeCanvasSelection(parsed);
  assert.equal(selection.page.path, "/");
  assert.equal(selection.page.search, "?a=1");
});

test("элементы области чистятся от пустых и повторов", () => {
  const parsed = canvasSelectionSchema.parse(rawSelection({
    kind: "area",
    elements: ["h2.title", " h2.title ", "", "p.lead", "button.cta"],
  }));
  const selection = normalizeCanvasSelection(parsed);
  assert.deepEqual(selection.elements, ["h2.title", "p.lead", "button.cta"]);
});

test("проверка отклоняет неизвестный вид выделения и слишком маленькое окно", () => {
  assert.equal(canvasSelectionSchema.safeParse(rawSelection({ kind: "page" })).success, false);
  assert.equal(
    canvasSelectionSchema.safeParse(rawSelection({ page: { path: "/", search: "", scrollX: 0, scrollY: 0, width: 10, height: 800 } })).success,
    false,
  );
});
