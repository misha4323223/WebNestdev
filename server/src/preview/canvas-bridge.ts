/**
 * Мост канваса для предпросмотра на публичном адресе.
 *
 * В панели и во вкладке канваса предпросмотр на своём домене — чужой origin, поэтому
 * документ приложения родителю не прочитать. Маленький скрипт внутри приложения делает то же,
 * что прямой доступ к кадру: подсвечивает элемент под мышью, принимает клик или протяжку
 * рамкой и отправляет родителю описание выделения. Без команды родителя скрипт ничего не
 * делает и не меняет поведение страницы.
 *
 * Скрипт отдаётся самим слушателем публичного адреса (`CANVAS_BRIDGE_PATH`), а не инлайном:
 * политика содержимого приложения может запрещать инлайн-скрипты.
 */

/** Путь моста на публичном адресе предпросмотра. */
export const CANVAS_BRIDGE_PATH = "/__nest/canvas.js";
/** Команда родителя → приложение: `{action:"start"|"stop"}`. */
export const CANVAS_COMMAND = "nest-canvas-command";
/** Ответ приложения → родитель: выделение или отмена. */
export const CANVAS_RESULT = "nest-canvas-selection";

/**
 * Скрипт внутри приложения. Намеренно без модулей и новых синтаксисов: он попадает в чужой
 * документ, собранный каким угодно сборщиком.
 */
export const CANVAS_BRIDGE_SCRIPT = String.raw`(function () {
  if (window.__nestCanvasBridge) return;
  window.__nestCanvasBridge = true;
  var COMMAND = "__NEST_CANVAS_COMMAND__";
  var RESULT = "__NEST_CANVAS_RESULT__";
  var parentOrigin = "";
  var active = false;
  var hovered = null;
  var selected = null;
  var style = null;
  var overlay = null;
  var startX = null;
  var startY = null;
  var dragging = false;
  var suppressClick = false;

  function collapse(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }
  function escapeIdent(value) {
    if (window.CSS && CSS.escape) return CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  }
  function selectorFor(element) {
    var parts = [];
    var node = element;
    while (node && parts.length < 5) {
      var tag = node.tagName.toLowerCase();
      if (tag === "html" || tag === "body") break;
      var part = tag;
      if (node.id) part += "#" + escapeIdent(node.id);
      else {
        var name = null;
        for (var i = 0; i < node.classList.length; i++) {
          var candidate = node.classList[i];
          if (candidate && candidate.indexOf("__nest-canvas") !== 0) { name = candidate; break; }
        }
        if (name) part += "." + escapeIdent(name);
      }
      parts.unshift(part);
      node = node.parentElement;
    }
    return parts.join(" > ") || element.tagName.toLowerCase();
  }
  function rectOf(element) {
    var box = element.getBoundingClientRect();
    return { x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) };
  }
  function pageInfo() {
    return {
      path: location.pathname,
      search: location.search,
      scrollX: Math.round(window.scrollX || 0),
      scrollY: Math.round(window.scrollY || 0),
      width: window.innerWidth,
      height: window.innerHeight
    };
  }
  function stylesFor(element) {
    var box = element.getBoundingClientRect();
    var computed = getComputedStyle(element);
    var parts = [];
    if (computed.color) parts.push("цвет " + computed.color);
    if (computed.backgroundColor && computed.backgroundColor !== "rgba(0, 0, 0, 0)") parts.push("фон " + computed.backgroundColor);
    var family = String(computed.fontFamily || "").split(",")[0].replace(/["']/g, "").trim();
    if (family) parts.push("шрифт " + computed.fontSize + " " + family);
    if (computed.borderRadius && computed.borderRadius !== "0px") parts.push("радиус " + computed.borderRadius);
    if (box.width && box.height) parts.push("размер " + Math.round(box.width) + "×" + Math.round(box.height));
    return parts.join(", ");
  }
  function describe(element) {
    var tag = element.tagName.toLowerCase();
    var name = null;
    for (var i = 0; i < element.classList.length; i++) {
      var candidate = element.classList[i];
      if (candidate && candidate.indexOf("__nest-canvas") !== 0) { name = candidate; break; }
    }
    var text = collapse(element.textContent).slice(0, 70);
    return {
      label: tag + (name ? "." + name : "") + (text ? " «" + text + "»" : ""),
      selector: selectorFor(element),
      text: text,
      html: collapse(element.outerHTML).slice(0, 240),
      styles: stylesFor(element)
    };
  }
  function collectArea(rect) {
    var selectors = [];
    var texts = [];
    var elements = document.body ? document.body.querySelectorAll("*") : [];
    for (var i = 0; i < elements.length && selectors.length < 8; i++) {
      var element = elements[i];
      var tag = element.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "LINK" || tag === "META" || tag === "TEMPLATE" || tag === "HTML" || tag === "BODY") continue;
      var computed = getComputedStyle(element);
      if (computed.display === "none" || computed.visibility === "hidden" || computed.opacity === "0") continue;
      var box = element.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      var cx = box.left + box.width / 2;
      var cy = box.top + box.height / 2;
      if (cx < rect.x || cx > rect.x + rect.width || cy < rect.y || cy > rect.y + rect.height) continue;
      var hasText = false;
      for (var n = element.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3 && collapse(n.nodeValue)) { hasText = true; break; }
      }
      var meaningful = hasText || tag === "IMG" || tag === "INPUT" || tag === "BUTTON" || tag === "A" ||
        tag === "H1" || tag === "H2" || tag === "H3" || tag === "H4" || tag === "P" || tag === "LI";
      if (!meaningful) continue;
      var selector = selectorFor(element);
      if (selectors.indexOf(selector) === -1) selectors.push(selector);
      if (hasText) {
        var text = collapse(element.textContent).slice(0, 80);
        if (text && texts.indexOf(text) === -1 && texts.length < 6) texts.push(text);
      }
    }
    return { selectors: selectors.slice(0, 8), text: texts.join(" · ").slice(0, 400) };
  }
  function addStyle() {
    if (style) return;
    style = document.createElement("style");
    style.setAttribute("data-nest-canvas", "");
    style.textContent =
      ".__nest-canvas-hover{outline:2px solid #cfbc9c !important;outline-offset:2px !important}" +
      ".__nest-canvas-selected{outline:2px solid #8fdcb0 !important;outline-offset:2px !important}" +
      ".__nest-canvas-active,.__nest-canvas-active *{cursor:crosshair !important}";
    if (document.head) document.head.appendChild(style);
  }
  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = document.createElement("div");
    overlay.setAttribute("data-nest-canvas", "overlay");
    overlay.style.cssText = "position:fixed;border:2px solid #cfbc9c;background:rgba(207,188,156,.16);pointer-events:none;z-index:2147483646;box-sizing:border-box;display:none;left:0;top:0;width:0;height:0";
    (document.body || document.documentElement).appendChild(overlay);
    return overlay;
  }
  function showOverlay(x1, y1, x2, y2) {
    var box = ensureOverlay();
    box.style.left = Math.min(x1, x2) + "px";
    box.style.top = Math.min(y1, y2) + "px";
    box.style.width = Math.abs(x2 - x1) + "px";
    box.style.height = Math.abs(y2 - y1) + "px";
    box.style.display = "block";
  }
  function hideOverlay() {
    if (overlay) overlay.style.display = "none";
  }
  function clearHover() {
    if (hovered) hovered.classList.remove("__nest-canvas-hover");
    hovered = null;
  }
  function clearSelected() {
    if (selected) selected.classList.remove("__nest-canvas-selected");
    selected = null;
  }
  function pickable(target) {
    if (!target || target.nodeType !== 1) return null;
    if (target === document.documentElement || target === document.body) return null;
    for (var node = target; node; node = node.parentElement) {
      if (node.getAttribute && node.getAttribute("data-nest-canvas")) return null;
    }
    return target;
  }
  function reply(message) {
    if (!parentOrigin) return;
    try {
      if (window.parent && window.parent !== window) window.parent.postMessage(message, parentOrigin);
    } catch (error) { /* окно закрылось — отвечать некому */ }
  }
  function selectElement(element) {
    clearHover();
    clearSelected();
    var info = describe(element);
    selected = element;
    element.classList.add("__nest-canvas-selected");
    reply({
      type: RESULT,
      selection: {
        kind: "element",
        label: info.label,
        selector: info.selector,
        text: info.text,
        html: info.html,
        styles: info.styles,
        rect: rectOf(element),
        page: pageInfo(),
        elements: []
      }
    });
  }
  function selectArea(rect) {
    clearSelected();
    clearHover();
    var area = collectArea(rect);
    reply({
      type: RESULT,
      selection: {
        kind: "area",
        label: "Область " + rect.width + "×" + rect.height,
        selector: "",
        text: area.text,
        html: "",
        styles: "",
        rect: rect,
        page: pageInfo(),
        elements: area.selectors
      }
    });
  }
  function rectFrom(x1, y1, x2, y2) {
    var left = Math.max(0, Math.min(x1, x2));
    var top = Math.max(0, Math.min(y1, y2));
    var right = Math.min(window.innerWidth, Math.max(x1, x2));
    var bottom = Math.min(window.innerHeight, Math.max(y1, y2));
    return { x: Math.round(left), y: Math.round(top), width: Math.max(0, Math.round(right - left)), height: Math.max(0, Math.round(bottom - top)) };
  }
  function onMove(event) {
    if (startX !== null) {
      var dx = event.clientX - startX;
      var dy = event.clientY - startY;
      if (!dragging && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) dragging = true;
      if (dragging) {
        event.preventDefault();
        event.stopPropagation();
        showOverlay(startX, startY, event.clientX, event.clientY);
      }
      return;
    }
    var element = pickable(event.target);
    if (!element || element === hovered) return;
    clearHover();
    hovered = element;
    hovered.classList.add("__nest-canvas-hover");
  }
  function onDown(event) {
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    startX = event.clientX;
    startY = event.clientY;
    dragging = false;
    suppressClick = false;
    clearHover();
  }
  function onUp(event) {
    if (startX === null) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    var sx = startX;
    var sy = startY;
    var ex = event.clientX;
    var ey = event.clientY;
    startX = null;
    startY = null;
    if (dragging) {
      dragging = false;
      suppressClick = true;
      hideOverlay();
      var rect = rectFrom(sx, sy, ex, ey);
      if (rect.width >= 8 && rect.height >= 8) selectArea(rect);
      return;
    }
    suppressClick = true;
    var element = pickable(event.target) || pickable(document.elementFromPoint(ex, ey));
    if (element) selectElement(element);
  }
  function onClick(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    suppressClick = false;
  }
  function onKey(event) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (startX !== null || dragging) {
      startX = null;
      startY = null;
      dragging = false;
      hideOverlay();
    }
    clearHover();
    clearSelected();
    reply({ type: RESULT, cancelled: true });
  }
  function stop() {
    if (!active) return;
    active = false;
    document.removeEventListener("mousemove", onMove, true);
    document.removeEventListener("mousedown", onDown, true);
    document.removeEventListener("mouseup", onUp, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("keydown", onKey, true);
    document.documentElement.classList.remove("__nest-canvas-active");
    startX = null;
    startY = null;
    dragging = false;
    hideOverlay();
    clearHover();
    clearSelected();
  }
  function start() {
    if (style) style.remove();
    style = null;
    addStyle();
    clearSelected();
    clearHover();
    hideOverlay();
    if (active) return;
    active = true;
    document.documentElement.classList.add("__nest-canvas-active");
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("mouseup", onUp, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
  }
  window.addEventListener("message", function (event) {
    if (!event.data || event.data.type !== COMMAND) return;
    if (window.parent === window || event.source !== window.parent) return;
    if (event.data.action === "start") {
      parentOrigin = event.origin;
      start();
      return;
    }
    stop();
  });
})();`
  .replaceAll("__NEST_CANVAS_RESULT__", CANVAS_RESULT)
  .replaceAll("__NEST_CANVAS_COMMAND__", CANVAS_COMMAND);

/** Тег, который вставляется в документ приложения. */
export const CANVAS_BRIDGE_TAG = '<script src="' + CANVAS_BRIDGE_PATH + '" data-nest-canvas-bridge defer></script>';

/** Вставка моста в HTML — те же правила, что у моста выбора элемента. */
export function canInjectCanvasBridge(contentType: string | null | undefined, contentEncoding: string | null | undefined): boolean {
  if (!(contentType ?? "").toLowerCase().includes("text/html")) return false;
  const encoding = (contentEncoding ?? "").trim().toLowerCase();
  return encoding === "" || encoding === "identity";
}

export function injectCanvasBridge(html: string): string {
  if (html.includes(CANVAS_BRIDGE_PATH)) return html;
  const lower = html.toLowerCase();
  const at = lower.lastIndexOf("</body>");
  return at === -1 ? html + CANVAS_BRIDGE_TAG : html.slice(0, at) + CANVAS_BRIDGE_TAG + html.slice(at);
}

export function canvasBridgeResponse(): { headers: Record<string, string>; body: Buffer } {
  const body = Buffer.from(CANVAS_BRIDGE_SCRIPT, "utf8");
  return {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "no-store",
      "content-length": String(body.length),
    },
    body,
  };
}
