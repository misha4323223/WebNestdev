import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import {
  API_RATE_LIMIT_DEFAULTS,
  apiRateLimitConfig,
  registerApiRateLimit,
  skipsApiRateLimit,
} from "./api-rate-limit.js";

test("конфиг: значения по умолчанию, границы и выключатель", () => {
  assert.deepEqual(apiRateLimitConfig({}), {
    max: API_RATE_LIMIT_DEFAULTS.max,
    windowMs: API_RATE_LIMIT_DEFAULTS.windowMs,
  });
  assert.equal(apiRateLimitConfig({ API_RATE_LIMIT_MAX: "50" }).max, 50);
  assert.equal(apiRateLimitConfig({ API_RATE_LIMIT_MAX: "0" }).max, 0, "0 — выключатель");
  assert.equal(apiRateLimitConfig({ API_RATE_LIMIT_MAX: "-5" }).max, 0);
  assert.equal(apiRateLimitConfig({ API_RATE_LIMIT_MAX: "abc" }).max, API_RATE_LIMIT_DEFAULTS.max);
  assert.equal(apiRateLimitConfig({ API_RATE_LIMIT_WINDOW_MS: "10" }).windowMs, 1_000, "окно не короче секунды");
});

test("health, ready, метрики и статика не считаются", () => {
  assert.equal(skipsApiRateLimit("/api/ready"), true);
  assert.equal(skipsApiRateLimit("/api/health"), true);
  assert.equal(skipsApiRateLimit("/api/health/hosting"), true);
  assert.equal(skipsApiRateLimit("/metrics"), true);
  assert.equal(skipsApiRateLimit("/assets/app.js"), true);
  assert.equal(skipsApiRateLimit("/api/projects"), false);
});

test("лимит: третий запрос к API получает 429, health и статика — нет", async () => {
  const app = Fastify();
  await registerApiRateLimit(app, { API_RATE_LIMIT_MAX: "2", API_RATE_LIMIT_WINDOW_MS: "60000" });
  app.get("/api/ping", async () => ({ ok: true }));
  app.get("/api/health", async () => ({ ok: true }));
  app.get("/assets/app.js", async () => "ok");

  assert.equal((await app.inject("/api/ping")).statusCode, 200);
  assert.equal((await app.inject("/api/ping")).statusCode, 200);
  const limited = await app.inject("/api/ping");
  assert.equal(limited.statusCode, 429);
  assert.match(limited.json().message, /Слишком много запросов/);
  assert.ok(Number(limited.json().retryAfter) >= 1);

  for (let index = 0; index < 5; index++) {
    assert.equal((await app.inject("/api/health")).statusCode, 200);
    assert.equal((await app.inject("/assets/app.js")).statusCode, 200);
  }
  await app.close();
});

test("API_RATE_LIMIT_MAX=0 не регистрирует лимит", async () => {
  const app = Fastify();
  let limited = false;
  await registerApiRateLimit(app, { API_RATE_LIMIT_MAX: "0" }).catch(error => {
    limited = true;
    throw error;
  });
  app.get("/api/ping", async () => ({ ok: true }));
  for (let index = 0; index < 10; index++) assert.equal((await app.inject("/api/ping")).statusCode, 200);
  assert.equal(limited, false);
  await app.close();
});
