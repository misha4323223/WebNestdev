import assert from "node:assert/strict";
import test from "node:test";
import {
  recordContextTrim,
  recordProviderFailover,
  recordProviderRequest,
  recordRunFailure,
  renderProviderMetrics,
  resetProviderTelemetry,
  routeStats,
  routeStatsSnapshot,
} from "./provider-telemetry.js";

test.beforeEach(() => resetProviderTelemetry());

test("успех и отказ считаются по маршруту и модели", () => {
  recordProviderRequest({ route: "morph/fp8", model: "deepseek/deepseek-v4.1-flash-1017", outcome: "ok", latencyMs: 1800 });
  recordProviderRequest({ route: "morph/fp8", model: "deepseek/deepseek-v4.1-flash-1017", outcome: "refused-shape", latencyMs: 220, shape: "tool-name", detail: 'invalid name: "fs.grep"' });
  const stats = routeStats("morph/fp8", "deepseek/deepseek-v4.1-flash-1017");
  assert.equal(stats?.requests, 2);
  assert.equal(stats?.outcomes.ok, 1);
  assert.equal(stats?.outcomes["refused-shape"], 1);
  assert.equal(stats?.refusals["tool-name"], 1);
  assert.equal(stats?.latencyMsMax, 1800);
  assert.equal(stats?.lastDetail.includes("fs.grep"), true);
});

test("метрики Prometheus содержат запросы, отказы, падения и срезы", () => {
  recordProviderRequest({ route: "auto", model: "m", outcome: "ok", latencyMs: 500 });
  recordProviderRequest({ route: "auto", model: "m", outcome: "refused-shape", shape: "images" });
  recordProviderRequest({ route: "auto", model: "m", outcome: "rate" });
  recordRunFailure("BAD_REQUEST");
  recordContextTrim("count");
  recordProviderFailover("sail-research/fp4");
  const text = renderProviderMetrics().join("\n");
  assert.match(text, /webnestdev_provider_requests_total\{route="auto",model="m",outcome="ok"\} 1/);
  assert.match(text, /webnestdev_provider_requests_total\{route="auto",model="m",outcome="refused-shape"\} 1/);
  assert.match(text, /webnestdev_provider_refusals_total\{route="auto",model="m",shape="images"\} 1/);
  assert.match(text, /webnestdev_provider_latency_ms_sum\{route="auto",model="m"\} 500/);
  assert.match(text, /webnestdev_agent_run_failures_total\{code="BAD_REQUEST"\} 1/);
  assert.match(text, /webnestdev_context_trim_total\{reason="count"\} 1/);
  assert.match(text, /webnestdev_provider_failovers_total\{route="sail-research\/fp4"\} 1/);
});

test("кавычки и переводы строк в подписи не ломают формат", () => {
  recordProviderRequest({ route: 'bad"route', model: "m", outcome: "ok" });
  const text = renderProviderMetrics().join("\n");
  assert.match(text, /route="bad\\"route"/);
});

test("память маршрутов ограничена и не растёт бесконечно", () => {
  for (let index = 0; index < 260; index++) {
    recordProviderRequest({ route: "route-" + index, model: "m", outcome: "ok" });
  }
  const snapshot = routeStatsSnapshot();
  assert.ok(snapshot.length <= 200, "маршрутов в памяти должно быть не больше 200");
  // Вытесняются давние маршруты, а не самые «плохие»: последние наблюдённые остаются.
  assert.equal(routeStats("route-259", "m")?.requests, 1);
});

test("пустые счётчики не печатаются: /metrics не раздувается строками с нулями", () => {
  assert.equal(renderProviderMetrics().length, 0);
});
