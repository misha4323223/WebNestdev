import test from "node:test";
import assert from "node:assert/strict";
import {
  CANVAS_BRIDGE_PATH,
  CANVAS_BRIDGE_SCRIPT,
  CANVAS_BRIDGE_TAG,
  CANVAS_COMMAND,
  CANVAS_RESULT,
  canInjectCanvasBridge,
  canvasBridgeResponse,
  injectCanvasBridge,
} from "./canvas-bridge.js";

test("мост канваса — отдельный скрипт с командами родителя и без заглушек", () => {
  assert.equal(CANVAS_BRIDGE_PATH, "/__nest/canvas.js");
  assert.ok(CANVAS_BRIDGE_SCRIPT.includes(CANVAS_COMMAND));
  assert.ok(CANVAS_BRIDGE_SCRIPT.includes(CANVAS_RESULT));
  assert.equal(CANVAS_BRIDGE_SCRIPT.includes("__NEST_CANVAS"), false);
  assert.match(CANVAS_BRIDGE_SCRIPT, /__nest-canvas-hover/);
  assert.match(CANVAS_BRIDGE_SCRIPT, /__nest-canvas-selected/);
  assert.match(CANVAS_BRIDGE_SCRIPT, /event\.source !== window\.parent/);
});

test("тег моста вставляется один раз и только в HTML без сжатия", () => {
  const html = "<!doctype html><html><body><h1>Привет</h1></body></html>";
  const injected = injectCanvasBridge(html);
  assert.ok(injected.includes(CANVAS_BRIDGE_TAG));
  assert.ok(injected.indexOf(CANVAS_BRIDGE_TAG) < injected.lastIndexOf("</body>"));
  assert.equal(injectCanvasBridge(injected), injected);
  assert.equal(injectCanvasBridge("<p>без body</p>"), "<p>без body</p>" + CANVAS_BRIDGE_TAG);
  assert.equal(canInjectCanvasBridge("text/html; charset=utf-8", undefined), true);
  assert.equal(canInjectCanvasBridge("text/html", "gzip"), false);
  assert.equal(canInjectCanvasBridge("application/json", undefined), false);
});

test("скрипт моста отдаётся как JavaScript без кэша", () => {
  const response = canvasBridgeResponse();
  assert.match(response.headers["content-type"], /application\/javascript/);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(Number(response.headers["content-length"]), response.body.length);
  assert.ok(response.body.toString("utf8").includes(CANVAS_RESULT));
});
