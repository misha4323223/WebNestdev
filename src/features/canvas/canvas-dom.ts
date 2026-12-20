import { describeElement, elementSelector } from "../../lib/element-pick";
import type { CanvasPage, CanvasRect, CanvasSelection } from "../../lib/canvas-types";

/** Служебные атрибуты и классы канваса не должны попадать в селектор и разметку. */
const INTERNAL_CLASS_PREFIX = "__nest-canvas";
const INTERNAL_ATTR = "data-nest-canvas";

export function isCanvasInternal(element: Element): boolean {
  if (element.hasAttribute(INTERNAL_ATTR)) return true;
  for (const name of Array.from(element.classList)) {
    if (name.startsWith(INTERNAL_CLASS_PREFIX)) return true;
  }
  return false;
}

/** Элемент под курсором, который можно выбрать: не html/body и не служебная разметка канваса. */
export function pickableElement(target: EventTarget | null, doc: Document): Element | null {
  if (!target || (target as Element).nodeType !== 1) return null;
  let element = target as Element;
  if (element === doc.documentElement || element === doc.body) return null;
  while (element) {
    if (isCanvasInternal(element)) return null;
    element = element.parentElement as Element;
  }
  return target as Element;
}

function rectOf(element: Element): CanvasRect {
  const box = element.getBoundingClientRect();
  return { x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) };
}

export function elementSelection(element: Element, page: CanvasPage): CanvasSelection {
  const described = describeElement(element);
  return {
    kind: "element",
    label: described.label,
    selector: described.selector,
    text: described.text,
    html: described.html,
    styles: described.styles,
    rect: rectOf(element),
    page,
    elements: [],
  };
}

function collapse(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

const MEANINGFUL_TAGS = new Set(["IMG", "INPUT", "BUTTON", "A", "H1", "H2", "H3", "H4", "P", "LI"]);

/** Селекторы и короткий текст элементов, попавших внутрь прямоугольной области. */
export function collectAreaElements(doc: Document, rect: CanvasRect): { elements: string[]; text: string } {
  const selectors: string[] = [];
  const texts: string[] = [];
  const all = doc.body ? Array.from(doc.body.querySelectorAll("*")) : [];
  for (const element of all) {
    if (selectors.length >= 8) break;
    const tag = element.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "LINK" || tag === "META" || tag === "TEMPLATE") continue;
    if (isCanvasInternal(element)) continue;
    const view = doc.defaultView;
    const computed = view ? view.getComputedStyle(element) : null;
    if (computed && (computed.display === "none" || computed.visibility === "hidden" || computed.opacity === "0")) continue;
    const box = element.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) continue;
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    if (cx < rect.x || cx > rect.x + rect.width || cy < rect.y || cy > rect.y + rect.height) continue;
    let hasText = false;
    for (let node = element.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === 3 && collapse(node.nodeValue ?? "")) {
        hasText = true;
        break;
      }
    }
    if (!hasText && !MEANINGFUL_TAGS.has(tag)) continue;
    const selector = elementSelector(element);
    if (!selectors.includes(selector)) selectors.push(selector);
    if (hasText) {
      const text = collapse(element.textContent ?? "").slice(0, 80);
      if (text && !texts.includes(text) && texts.length < 6) texts.push(text);
    }
  }
  return { elements: selectors.slice(0, 8), text: texts.join(" · ").slice(0, 400) };
}

export function areaSelection(doc: Document, rect: CanvasRect, page: CanvasPage): CanvasSelection {
  const area = collectAreaElements(doc, rect);
  return {
    kind: "area",
    label: "Область " + rect.width + "×" + rect.height,
    selector: "",
    text: area.text,
    html: "",
    styles: "",
    rect,
    page,
    elements: area.elements,
  };
}
