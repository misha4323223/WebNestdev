import test from "node:test";
import assert from "node:assert/strict";
import { buildCanvasPrompt, canvasPromptComment, DEFAULT_CANVAS_COMMENT } from "./prompt.js";
import type { CanvasSelection } from "./types.js";

function selection(overrides: Partial<CanvasSelection> = {}): CanvasSelection {
  return {
    kind: "element",
    label: "button.cta «Купить»",
    selector: "section.hero > button.cta",
    text: "Купить",
    html: "<button class=\"cta\">Купить</button>",
    styles: "цвет rgb(255, 255, 255), шрифт 16px Inter",
    rect: { x: 40, y: 120, width: 180, height: 44 },
    page: { path: "/", search: "", scrollX: 0, scrollY: 0, width: 1280, height: 800 },
    elements: [],
    ...overrides,
  };
}

test("задача по элементу содержит селектор, стили, комментарий и снимок", () => {
  const prompt = buildCanvasPrompt({
    comment: "Сделай кнопку крупнее",
    selection: selection(),
    screenshotPath: ".webnestdev/screenshots/canvas-1.png",
  });
  assert.match(prompt, /Задача из канваса предпросмотра/);
  assert.match(prompt, /Страница: \/ · окно 1280×800/);
  assert.match(prompt, /Элемент: button\.cta «Купить»/);
  assert.match(prompt, /Селектор: section\.hero > button\.cta/);
  assert.match(prompt, /HTML: <button class="cta">Купить<\/button>/);
  assert.match(prompt, /Сейчас: цвет rgb\(255, 255, 255\)/);
  assert.match(prompt, /Скриншот участка: \.webnestdev\/screenshots\/canvas-1\.png/);
  assert.match(prompt, /Что сделать: Сделай кнопку крупнее$/);
});

test("без комментария задача всё равно понятна, а без снимка нет строки о нём", () => {
  const prompt = buildCanvasPrompt({ comment: "   ", selection: selection(), screenshotPath: null });
  assert.ok(prompt.includes("Что сделать: " + DEFAULT_CANVAS_COMMENT));
  assert.equal(prompt.includes("Скриншот участка"), false);
});

test("задача по области перечисляет размер, селекторы и текст внутри", () => {
  const prompt = buildCanvasPrompt({
    comment: "Сделай блок выше",
    selection: selection({
      kind: "area",
      label: "Область 420×180",
      selector: "",
      html: "",
      styles: "",
      rect: { x: 120, y: 300, width: 420, height: 180 },
      elements: ["h2.title", "p.lead", "button.cta"],
      text: "Заголовок · Описание · Купить",
    }),
    screenshotPath: null,
  });
  assert.match(prompt, /выделил область экрана/);
  assert.match(prompt, /Область экрана: x=120, y=300, 420×180 px/);
  assert.match(prompt, /Элементы в области: h2\.title, p\.lead, button\.cta/);
  assert.match(prompt, /Текст в области: Заголовок · Описание · Купить/);
  assert.match(prompt, /Что сделать: Сделай блок выше$/);
});

test("короткая просьба из задачи канваса не содержит селектора, координат и снимка", () => {
  const prompt = buildCanvasPrompt({
    comment: "Сделай кнопку крупнее",
    selection: selection(),
    screenshotPath: ".webnestdev/screenshots/canvas-1.png",
  });
  assert.equal(canvasPromptComment(prompt), "Сделай кнопку крупнее");
  assert.equal(canvasPromptComment(buildCanvasPrompt({ comment: "  ", selection: selection() })), DEFAULT_CANVAS_COMMENT);
  assert.equal(canvasPromptComment("Задача из канваса предпросмотра: пользователь выделил…"), DEFAULT_CANVAS_COMMENT);
  assert.equal(canvasPromptComment("Сделай кнопку крупнее"), null);
});
