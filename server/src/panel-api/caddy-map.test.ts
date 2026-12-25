import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { panelApiHost } from "./addresses.js";
import { renderPanelApiMap, renderUnsavedPanelApiMap } from "./caddy-map.js";

const nodes = [
  { id: "node-1", upstream: "10.0.0.4:8787" },
  { id: "node-2", upstream: "10.0.0.5:8787" },
  { id: "node-3", upstream: "10.0.0.6:8787" },
];

test("хост API берётся только из безопасного адреса: IPv4 или имя, без схемы и мусора", () => {
  assert.equal(panelApiHost("10.0.0.4:8791"), "10.0.0.4");
  assert.equal(panelApiHost("http://10.0.0.5:8790/"), "10.0.0.5");
  assert.equal(panelApiHost("node-2.internal:8790"), "node-2.internal");
  assert.equal(panelApiHost(""), null);
  assert.equal(panelApiHost("10.0.0.999:1"), null);
  assert.equal(panelApiHost("[::1]:8790"), null);
  assert.equal(panelApiHost("10.0.0.4\nне адрес"), null);
});

test("map без сохранённого выбора оставляет решение прежней переменной PANEL_API_VIA_NODE1", () => {
  const map = renderUnsavedPanelApiMap();
  assert.match(map, /^map \{env\.WEBNESTDEV_NODE_ID\} \{panel_api_upstream\} \{/m);
  assert.match(map, /^\tdefault ""$/m);
  assert.doesNotMatch(map, /10\.0\.0\.\d/);
});

test("map с выбранной нодой: она сама получает local, остальные — её API; выключение — всё local", () => {
  const toNode1 = renderPanelApiMap("node-1", nodes);
  assert.match(toNode1, /^\tnode-1 "local"$/m);
  assert.match(toNode1, /^\tnode-2 "10\.0\.0\.4:8787"$/m);
  assert.match(toNode1, /^\tnode-3 "10\.0\.0\.4:8787"$/m);
  assert.match(toNode1, /^\tdefault "local"$/m);

  const toNode2 = renderPanelApiMap("node-2", nodes);
  assert.match(toNode2, /^\tnode-1 "10\.0\.0\.5:8787"$/m);
  assert.match(toNode2, /^\tnode-2 "local"$/m);

  const off = renderPanelApiMap(null, nodes);
  assert.match(off, /^\tdefault "local"$/m);
  assert.doesNotMatch(off, /10\.0\.0\.\d/);

  assert.throws(() => renderPanelApiMap("node-9", nodes), /нет приватного адреса API/);
});

test("deploy/Caddyfile импортирует panel-api.map в блоке панели и держит статические адреса нод", async () => {
  const config = await readFile(fileURLToPath(new URL("../../../deploy/Caddyfile", import.meta.url)), "utf8");
  const panelEnd = config.indexOf("# Публичный адрес предпросмотра проекта");
  const panel = config.slice(0, panelEnd);
  assert.match(panel, /import \/etc\/caddy\/custom\/panel-api\.map/);
  // Активный health-check не работает с upstream-placeholder'ом, поэтому у каждой ноды свой
  // статический handle, а map лишь выбирает адрес.
  for (const ip of ["10.0.0.4", "10.0.0.5", "10.0.0.6"]) {
    assert.match(panel, new RegExp("reverse_proxy " + ip.replace(/\./g, "\\.") + ":8787 webnestdev-server:8787"));
  }
  // В CEL-выражении placeholder пишется без кавычек: Caddy сам превращает его в вызов
  // caddyPlaceholder(); строка '...' с плейсхолдером внутри осталась бы просто строкой.
  assert.match(panel, /@panel_api_upstream_1 expression \{panel_api_upstream\} == "10\.0\.0\.4:8787"/);
  assert.match(panel, /@panel_api_via_node1 expression \{panel_api_upstream\} == "" && '\{\$PANEL_API_VIA_NODE1:0\}' == '1' && \{env\.WEBNESTDEV_NODE_ID\} != "node-1"/);
  assert.match(panel, /WEBNESTDEV_NODE_ID/);
  // Старые прямые условия на переменную не должны остаться без проверки map.
  assert.match(panel, /health_uri \/api\/ready/);
  assert.match(panel, /lb_try_duration 3s/);
});
