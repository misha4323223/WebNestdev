import assert from "node:assert/strict";
import test from "node:test";
import { providerHealthChecks, PROVIDER_THRESHOLDS } from "./provider-checks.js";
import {
  recordProviderRequest,
  recordRunFailure,
  recordRunStarted,
  resetProviderTelemetry,
} from "../provider/provider-telemetry.js";

test.beforeEach(() => resetProviderTelemetry());

function route(route: string, total: number, refused: number, model = "deepseek/deepseek-v4.1-flash-1017") {
  for (let index = 0; index < total - refused; index++) {
    recordProviderRequest({ route, model, outcome: "ok", latencyMs: 900 });
  }
  for (let index = 0; index < refused; index++) {
    recordProviderRequest({ route, model, outcome: "refused-shape", shape: "tool-name", detail: 'invalid name: "fs.grep"' });
  }
}

test("доля отказов маршрута выше 2% за пять минут — тревога с причиной", () => {
  route("morph/fp8", 100, 50);
  const check = providerHealthChecks().find(item => item.id === "provider");
  assert.ok(check);
  assert.equal(check.ok, false);
  assert.equal(check.value, 50);
  assert.equal(check.limit, PROVIDER_THRESHOLDS.refusalSharePercent);
  assert.match(check.detail ?? "", /morph\/fp8 — 50% за 5 мин/);
  assert.match(check.detail ?? "", /fs\.grep/);
});

test("один сломанный маршрут не тонет в здоровых", () => {
  route("baseten", 500, 0);
  route("modal", 500, 0);
  route("sail-research/fp4", 100, 5);
  const check = providerHealthChecks().find(item => item.id === "provider");
  assert.ok(check);
  // Общая доля была бы 0,5% — ниже порога, и маршрут остался бы незамеченным.
  assert.equal(check.ok, false);
  assert.equal(check.value, 5);
});

test("мало запросов — это не отказ маршрута", () => {
  route("modal", 3, 1);
  const check = providerHealthChecks().find(item => item.id === "provider");
  assert.ok(check);
  assert.equal(check.ok, true);
  assert.equal(check.value, null);
  assert.match(check.detail ?? "", /запросов не было|статистики мало/u);
});

test("доля упавших запусков агента выше 1% — тревога с числом", () => {
  for (let index = 0; index < 30; index++) recordRunStarted();
  recordRunFailure("BAD_REQUEST");
  recordRunFailure("BAD_REQUEST");
  recordRunFailure("RATE_LIMIT");
  const check = providerHealthChecks().find(item => item.id === "runs");
  assert.ok(check);
  assert.equal(check.ok, false);
  assert.equal(check.value, 10);
  assert.equal(check.limit, PROVIDER_THRESHOLDS.runFailureSharePercent);
  assert.match(check.detail ?? "", /упало 3 из 30/u);
});

test("спокойный час не поднимает тревогу", () => {
  route("baseten", 200, 0);
  for (let index = 0; index < 40; index++) recordRunStarted();
  const checks = providerHealthChecks();
  assert.equal(checks.length, 2);
  assert.equal(checks.every(item => item.ok === true), true);
});
