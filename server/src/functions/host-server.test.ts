import assert from "node:assert/strict";
import test from "node:test";
import { createFunctionsHostServer, type FunctionsHostDeps } from "./host-server.js";
import { FunctionInvokeError } from "./invoke.js";
import { FunctionCapacityError } from "./function-limiter.js";
import { RequestGateError } from "./request-gate.js";
import { functionMetricsSnapshot, resetFunctionMetricsForTests } from "./metrics.js";
import { resetFunctionResponseCacheForTests } from "./response-cache.js";
import { localBudget } from "./local-budget.js";
import type { HostingSite } from "../hosting/types.js";
import type { FunctionReleaseManifest } from "./build.js";

const site: HostingSite = {
  id: "site-1",
  userId: "user-1",
  projectId: "project-1",
  slug: "demo",
  status: "live",
  activeReleaseId: "abcdef01",
  publishingReleaseId: null,
  nodeId: "node-1",
  lastError: "",
  suspendReason: "",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  publishedAt: "2026-01-01T00:00:00.000Z",
  unpublishedAt: null,
  suspendedAt: null,
};

const manifest: FunctionReleaseManifest = {
  version: 1,
  runtime: "node",
  bytes: 10,
  functions: [
    {
      name: "hello",
      path: "/api/hello",
      methods: ["GET", "POST"],
      handler: "node:functions/hello.ts#handler",
      file: "index.mjs",
      bytes: 10,
      sha256: "x",
      timeoutMs: 5000,
      memoryMb: 128,
    },
  ],
};

function deps(overrides: Partial<FunctionsHostDeps> = {}): FunctionsHostDeps {
  return {
    getSiteBySlug: async slug => (slug === "demo" ? site : null),
    getSite: async id => (id === site.id ? site : null),
    getDomainByHostname: async hostname => (hostname === "www.example.com" ? { siteId: site.id } as never : null),
    readManifest: async () => manifest,
    invoke: async () => ({ status: 200, headers: { "content-type": "text/plain" }, body: Buffer.from("ok") }),
    secrets: async () => ({ TOKEN: "secret" }),
    apiRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
    ...overrides,
  };
}

test("вызывает функцию по Host и пути, возвращая её ответ", async () => {
  const app = createFunctionsHostServer(deps());
  try {
    const response = await app.inject({ method: "GET", url: "/api/hello?name=x", headers: { host: "demo.host.nestdev.ru" } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body, "ok");
    assert.equal(response.headers["content-type"], "text/plain");
  } finally {
    await app.close();
  }
});

test("успешный вызов попадает в метрики функции", async () => {
  resetFunctionMetricsForTests();
  const app = createFunctionsHostServer(deps());
  try {
    const response = await app.inject({ method: "GET", url: "/api/hello", headers: { host: "demo.host.nestdev.ru" } });
    assert.equal(response.statusCode, 200);
    const metrics = functionMetricsSnapshot();
    assert.equal(metrics.requests, 1);
    assert.equal(metrics.completed, 1);
    assert.equal(metrics.statuses["2xx"], 1);
    assert.equal(metrics.responseBytes, 2);
    assert.equal(metrics.invokeFailed, 0);
  } finally {
    await app.close();
  }
});

test("кеширует GET с явной политикой и не кеширует запрос с cookie", async () => {
  resetFunctionMetricsForTests();
  resetFunctionResponseCacheForTests();
  let calls = 0;
  const cachedManifest: FunctionReleaseManifest = {
    ...manifest,
    functions: [{ ...manifest.functions[0]!, cache: { ttlSeconds: 60 } }],
  };
  const app = createFunctionsHostServer(deps({
    readManifest: async () => cachedManifest,
    invoke: async () => {
      calls += 1;
      return { status: 200, headers: { "content-type": "text/plain" }, body: Buffer.from("ok") };
    },
  }));
  try {
    const first = await app.inject({ method: "GET", url: "/api/hello", headers: { host: "demo.host.nestdev.ru" } });
    const second = await app.inject({ method: "GET", url: "/api/hello", headers: { host: "demo.host.nestdev.ru" } });
    const withCookie = await app.inject({ method: "GET", url: "/api/hello", headers: { host: "demo.host.nestdev.ru", cookie: "session=1" } });
    assert.equal(first.statusCode, 200);
    assert.equal(second.headers["x-function-cache"], "HIT");
    assert.equal(calls, 2, "второй публичный GET и запрос с cookie не должны брать один ответ");
    assert.equal(withCookie.statusCode, 200);
    assert.equal(functionMetricsSnapshot().cache.hits, 1);
  } finally {
    await app.close();
  }
});

test("кеширует публичный GET по умолчанию, даже если в манифесте нет cache", async () => {
  localBudget.reset();
  resetFunctionResponseCacheForTests();
  let calls = 0;
  const readOnlyManifest: FunctionReleaseManifest = {
    ...manifest,
    functions: [{ ...manifest.functions[0]!, methods: ["GET"] }],
  };
  const app = createFunctionsHostServer(deps({
    readManifest: async () => readOnlyManifest,
    invoke: async () => {
      calls += 1;
      return {
        status: 200,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
        body: Buffer.from("{\"ok\":true}"),
      };
    },
  }));
  try {
    const headers = { host: "demo.host.nestdev.ru" };
    const first = await app.inject({ method: "GET", url: "/api/hello", headers });
    const second = await app.inject({ method: "GET", url: "/api/hello", headers });
    const withToken = await app.inject({ method: "GET", url: "/api/hello", headers: { ...headers, "x-admin-token": "t" } });
    const withRange = await app.inject({ method: "GET", url: "/api/hello", headers: { ...headers, range: "bytes=0-1" } });
    assert.equal(first.statusCode, 200);
    assert.equal(first.headers["x-function-cache"], undefined);
    assert.equal(second.headers["x-function-cache"], "HIT", "no-store от шаблона не мешает платформенному кешу read-only функций");
    assert.equal(withToken.headers["x-function-cache"], undefined);
    assert.equal(withRange.headers["x-function-cache"], undefined);
    assert.equal(calls, 3, "второй публичный GET взят из кеша, запросы с токеном и Range идут в функцию");
  } finally {
    localBudget.reset();
    resetFunctionResponseCacheForTests();
    await app.close();
  }
});

test("cache: false в манифесте выключает кеш публичного GET", async () => {
  localBudget.reset();
  resetFunctionResponseCacheForTests();
  let calls = 0;
  const noCacheManifest: FunctionReleaseManifest = {
    ...manifest,
    functions: [{ ...manifest.functions[0]!, methods: ["GET"], cache: false }],
  };
  const app = createFunctionsHostServer(deps({
    readManifest: async () => noCacheManifest,
    invoke: async () => {
      calls += 1;
      return { status: 200, headers: {}, body: Buffer.from("ok") };
    },
  }));
  try {
    const headers = { host: "demo.host.nestdev.ru" };
    await app.inject({ method: "GET", url: "/api/hello", headers });
    const second = await app.inject({ method: "GET", url: "/api/hello", headers });
    assert.equal(second.headers["x-function-cache"], undefined);
    assert.equal(calls, 2);
  } finally {
    localBudget.reset();
    resetFunctionResponseCacheForTests();
    await app.close();
  }
});

test("успешный POST сбрасывает кеш сайта, ошибка записи не сбрасывает", async () => {
  localBudget.reset();
  resetFunctionResponseCacheForTests();
  let calls = 0;
  const invalidated: string[] = [];
  const cachedManifest: FunctionReleaseManifest = {
    ...manifest,
    functions: [{ ...manifest.functions[0]!, cache: { ttlSeconds: 60 } }],
  };
  const app = createFunctionsHostServer(deps({
    readManifest: async () => cachedManifest,
    invoke: async () => {
      calls += 1;
      return { status: 200, headers: {}, body: Buffer.from("ok") };
    },
    invalidateCache: async siteId => {
      invalidated.push(siteId);
      resetFunctionResponseCacheForTests();
    },
  }));
  try {
    const headers = { host: "demo.host.nestdev.ru" };
    await app.inject({ method: "GET", url: "/api/hello", headers });
    const hit = await app.inject({ method: "GET", url: "/api/hello", headers });
    assert.equal(hit.headers["x-function-cache"], "HIT");

    const post = await app.inject({ method: "POST", url: "/api/hello", headers });
    assert.equal(post.statusCode, 200);
    assert.deepEqual(invalidated, [site.id]);

    const afterPost = await app.inject({ method: "GET", url: "/api/hello", headers });
    assert.equal(afterPost.headers["x-function-cache"], undefined);
    assert.equal(calls, 3, "после POST публичный GET снова выполняет функцию");
  } finally {
    localBudget.reset();
    resetFunctionResponseCacheForTests();
    await app.close();
  }
});

test("при переполнении пула отвечает 503 и не запускает контейнер", async () => {
  resetFunctionMetricsForTests();
  let invoked = false;
  const app = createFunctionsHostServer(deps({
    acquireSlot: async () => { throw new FunctionCapacityError(); },
    invoke: async () => { invoked = true; return { status: 200, headers: {}, body: Buffer.from("ok") }; },
  }));
  try {
    const response = await app.inject({ method: "GET", url: "/api/hello", headers: { host: "demo.host.nestdev.ru" } });
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers["retry-after"], "1");
    assert.match(response.body, /слишком много функций/);
    assert.equal(invoked, false);
    const metrics = functionMetricsSnapshot();
    assert.equal(metrics.capacityRejected, 1);
    assert.equal(metrics.statuses["5xx"], 1);
  } finally {
    await app.close();
  }
});

test("не подменяет отсутствующий API страницей и отвечает 404", async () => {
  const app = createFunctionsHostServer(deps());
  try {
    const response = await app.inject({ method: "GET", url: "/api/missing", headers: { host: "demo.host.nestdev.ru" } });
    assert.equal(response.statusCode, 404);
    assert.match(response.body, /Функция не найдена/);
  } finally {
    await app.close();
  }
});

test("не разрешает метод вне манифеста", async () => {
  const app = createFunctionsHostServer(deps());
  try {
    const response = await app.inject({ method: "DELETE", url: "/api/hello", headers: { host: "demo.host.nestdev.ru" } });
    assert.equal(response.statusCode, 405);
    assert.equal(response.headers.allow, "GET, POST");
  } finally {
    await app.close();
  }
});

test("отдаёт 502 с именем функции, когда исполнитель упал", async () => {
  const logs: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
  const app = createFunctionsHostServer(
    deps({ invoke: async () => { throw new FunctionInvokeError("boom", 502); } }),
  );
  try {
    const response = await app.inject({ method: "GET", url: "/api/hello", headers: { host: "demo.host.nestdev.ru" } });
    assert.equal(response.statusCode, 502);
    assert.match(response.body, /boom/);
    assert.match(response.body, /hello/);
    assert.ok(
      logs.some(line => /function failed/.test(line) && /site="demo"/.test(line) && /function="hello"/.test(line) && /status="502"/.test(line) && /boom/.test(line)),
      "причина падения функции должна попадать в лог процесса",
    );
  } finally {
    console.warn = originalWarn;
    await app.close();
  }
});

test("передаёт функции исходное тело POST, включая JSON и query", async () => {
  let seen: { method?: string; path?: string; query?: Record<string, string>; search?: string; bodyBase64?: string } = {};
  let seenProjectId = "";
  const app = createFunctionsHostServer(
    deps({
      invoke: async input => {
        seen = input.request;
        seenProjectId = input.projectId;
        return { status: 200, headers: {}, body: Buffer.from("ok") };
      },
    }),
  );
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/hello?x=1",
      headers: { host: "demo.host.nestdev.ru", "content-type": "application/json" },
      payload: '{"name":"Ada"}',
    });
    assert.equal(response.statusCode, 200);
    assert.equal(seen.method, "POST");
    assert.equal(seen.path, "/api/hello");
    assert.deepEqual(seen.query, { x: "1" });
    assert.equal(seen.search, "?x=1");
    assert.equal(Buffer.from(seen.bodyBase64 ?? "", "base64").toString("utf8"), '{"name":"Ada"}');
    assert.equal(seenProjectId, "project-1", "функция получает projectId для монтирования CA базы");
  } finally {
    await app.close();
  }
});

test("API-хост снимает slug, сохраняет query и отвечает на preflight", async () => {
  const previous = process.env.HOSTING_API_HOST;
  process.env.HOSTING_API_HOST = "api.host.nestdev.ru";
  let seen: { method?: string; path?: string; query?: Record<string, string>; search?: string } = {};
  const app = createFunctionsHostServer(deps({
    invoke: async input => {
      seen = input.request;
      return { status: 201, headers: { "content-type": "application/json" }, body: Buffer.from("{\"ok\":true}") };
    },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: "/demo/api/hello?x=1&x=2",
      headers: { host: "api.host.nestdev.ru", origin: "https://demo.host.nestdev.ru", "content-type": "application/json" },
      payload: '{"name":"Ada"}',
    });
    assert.equal(response.statusCode, 201);
    assert.equal(seen.method, "POST");
    assert.equal(seen.path, "/api/hello");
    assert.deepEqual(seen.query, { x: "1,2" });
    assert.equal(seen.search, "?x=1&x=2");
    assert.equal(response.headers["access-control-allow-origin"], "https://demo.host.nestdev.ru", "свой сайт получает точный origin, а не *");
    assert.match(String(response.headers.vary), /Origin/);

    const preflight = await app.inject({
      method: "OPTIONS",
      url: "/demo/api/hello",
      headers: {
        host: "api.host.nestdev.ru",
        origin: "https://demo.host.nestdev.ru",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    assert.equal(preflight.statusCode, 204);
    assert.match(String(preflight.headers["access-control-allow-methods"]), /POST/);
    assert.equal(preflight.headers["access-control-allow-headers"], "content-type");
    assert.equal(preflight.headers["access-control-allow-origin"], "https://demo.host.nestdev.ru");

    const invalid = await app.inject({ method: "GET", url: "/demo/other/hello", headers: { host: "api.host.nestdev.ru" } });
    assert.equal(invalid.statusCode, 404);
  } finally {
    await app.close();
    if (previous === undefined) delete process.env.HOSTING_API_HOST;
    else process.env.HOSTING_API_HOST = previous;
  }
});

test("API-хост отдаёт 429 до запуска функции, когда лимит частоты исчерпан", async () => {
  const previous = process.env.HOSTING_API_HOST;
  process.env.HOSTING_API_HOST = "api.nestdev.ru";
  const checked: Array<{ siteId: string; ip: string }> = [];
  let invoked = false;
  const app = createFunctionsHostServer(deps({
    apiRateLimit: async (siteId, ip) => {
      checked.push({ siteId, ip });
      return { allowed: false, retryAfter: 17 };
    },
    invoke: async () => {
      invoked = true;
      return { status: 200, headers: {}, body: Buffer.from("ok") };
    },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: "/demo/api/hello",
      headers: { host: "api.nestdev.ru", origin: "https://demo.host.nestdev.ru", "content-type": "application/json" },
      payload: "{}",
    });
    assert.equal(response.statusCode, 429);
    assert.equal(response.headers["retry-after"], "17");
    assert.equal(response.headers["access-control-allow-origin"], "https://demo.host.nestdev.ru");
    assert.match(response.body, /RATE_LIMITED/);
    assert.equal(invoked, false);
    assert.deepEqual(checked, [{ siteId: site.id, ip: "127.0.0.1" }]);

    const preflight = await app.inject({
      method: "OPTIONS",
      url: "/demo/api/hello",
      headers: { host: "api.nestdev.ru", origin: "https://demo.host.nestdev.ru" },
    });
    assert.equal(preflight.statusCode, 204);
    assert.equal(checked.length, 1, "preflight не должен расходовать лимит");
  } finally {
    await app.close();
    if (previous === undefined) delete process.env.HOSTING_API_HOST;
    else process.env.HOSTING_API_HOST = previous;
  }
});

test("API-хост не отдаёт CORS чужому источнику и принимает только свой сайт и платформу", async () => {
  const previousApi = process.env.HOSTING_API_HOST;
  const previousOrigins = process.env.WEBNESTDEV_ALLOWED_ORIGINS;
  process.env.HOSTING_API_HOST = "api.nestdev.ru";
  process.env.WEBNESTDEV_ALLOWED_ORIGINS = "https://nestdev.ru";
  const app = createFunctionsHostServer(deps());
  try {
    const evil = await app.inject({
      method: "POST",
      url: "/demo/api/hello",
      headers: { host: "api.nestdev.ru", origin: "https://evil.example", "content-type": "application/json" },
      payload: "{}",
    });
    assert.equal(evil.headers["access-control-allow-origin"], undefined, "чужой сайт не получает доступ к API");
    assert.match(String(evil.headers.vary), /Origin/);

    const evilPreflight = await app.inject({
      method: "OPTIONS",
      url: "/demo/api/hello",
      headers: { host: "api.nestdev.ru", origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    assert.equal(evilPreflight.statusCode, 204);
    assert.equal(evilPreflight.headers["access-control-allow-origin"], undefined);

    const ownDomain = await app.inject({
      method: "GET",
      url: "/demo/api/hello",
      headers: { host: "api.nestdev.ru", origin: "https://www.example.com" },
    });
    assert.equal(ownDomain.headers["access-control-allow-origin"], "https://www.example.com", "свой домен сайта разрешён");

    const platform = await app.inject({
      method: "GET",
      url: "/demo/api/hello",
      headers: { host: "api.nestdev.ru", origin: "https://nestdev.ru" },
    });
    assert.equal(platform.headers["access-control-allow-origin"], "https://nestdev.ru", "адрес платформы из allowlist разрешён");

    const foreignSite = await app.inject({
      method: "GET",
      url: "/demo/api/hello",
      headers: { host: "api.nestdev.ru", origin: "https://other.host.nestdev.ru" },
    });
    assert.equal(foreignSite.headers["access-control-allow-origin"], undefined, "чужой сайт платформы не получает доступ к API");
  } finally {
    await app.close();
    if (previousApi === undefined) delete process.env.HOSTING_API_HOST;
    else process.env.HOSTING_API_HOST = previousApi;
    if (previousOrigins === undefined) delete process.env.WEBNESTDEV_ALLOWED_ORIGINS;
    else process.env.WEBNESTDEV_ALLOWED_ORIGINS = previousOrigins;
  }
});

test("перегруженная дверь отвечает 503 до вызова функции", async () => {
  let invoked = false;
  const app = createFunctionsHostServer(deps({
    acquireRequest: async () => { throw new RequestGateError(); },
    invoke: async () => {
      invoked = true;
      return { status: 200, headers: {}, body: Buffer.from("ok") };
    },
  }));
  try {
    const response = await app.inject({ method: "GET", url: "/api/hello", headers: { host: "demo.host.nestdev.ru" } });
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers["retry-after"], "1");
    assert.match(response.body, /API_BUSY/);
    assert.equal(invoked, false);
  } finally {
    await app.close();
  }
});

test("общий бюджет сайта/аккаунта отвечает 429 до вызова функции", async () => {
  let invoked = false;
  const app = createFunctionsHostServer(deps({
    sharedBudget: async () => ({ allowed: false, retryAfter: 9 }),
    invoke: async () => {
      invoked = true;
      return { status: 200, headers: {}, body: Buffer.from("ok") };
    },
  }));
  try {
    const response = await app.inject({ method: "GET", url: "/api/hello", headers: { host: "demo.host.nestdev.ru" } });
    assert.equal(response.statusCode, 429);
    assert.equal(response.headers["retry-after"], "9");
    assert.match(response.body, /RATE_LIMITED/);
    assert.equal(invoked, false);
  } finally {
    await app.close();
  }
});

test("ставит задания из ответа функции в очередь до ответа клиенту", async () => {
  let seen: unknown = null;
  const app = createFunctionsHostServer(
    deps({
      invoke: async () => ({
        status: 202,
        headers: {},
        body: Buffer.from("accepted"),
        jobs: [{ name: "send-receipt", payload: { id: 1 }, idempotencyKey: "order:1" }],
      }),
      enqueueJobs: async input => {
        seen = input;
      },
    }),
  );
  try {
    const response = await app.inject({ method: "POST", url: "/api/hello", headers: { host: "demo.host.nestdev.ru" } });
    assert.equal(response.statusCode, 202);
    assert.deepEqual((seen as { requests: unknown[] }).requests, [{ name: "send-receipt", payload: { id: 1 }, idempotencyKey: "order:1" }]);
  } finally {
    await app.close();
  }
});

test("custom-domain ищет сайт по домену, а не по slug", async () => {
  const app = createFunctionsHostServer(deps());
  try {
    const response = await app.inject({ method: "GET", url: "/api/hello", headers: { host: "www.example.com" } });
    assert.equal(response.statusCode, 200);
  } finally {
    await app.close();
  }
});

test("сайт без активного релиза не вызывает функцию", async () => {
  const app = createFunctionsHostServer(
    deps({ getSiteBySlug: async () => ({ ...site, status: "draft", activeReleaseId: null }) }),
  );
  try {
    const response = await app.inject({ method: "GET", url: "/api/hello", headers: { host: "demo.host.nestdev.ru" } });
    assert.equal(response.statusCode, 404);
    assert.match(response.body, /Сайт не найден/);
  } finally {
    await app.close();
  }
});
