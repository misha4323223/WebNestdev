import assert from "node:assert/strict";
import test from "node:test";
import { CloudApiError, createCloudFunctionsClient } from "./api.js";

type Call = { url: string; method: string; body: unknown; auth: string };

function fakeFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      url: String(url),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: String((init?.headers as Record<string, string>)?.Authorization ?? ""),
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function json(value: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });
}

test("создаёт функцию через операцию и возвращает её id", async () => {
  const { calls, fetchImpl } = fakeFetch(call => {
    if (call.url.endsWith("/functions/v1/functions") && call.method === "POST") return json({ id: "op-fn", done: false });
    if (call.url.endsWith("/operations/op-fn")) return json({ id: "op-fn", done: true, response: { id: "fn-1", name: "wnd-site-site-1" } });
    return json({ message: "unexpected" }, 404);
  });
  const client = createCloudFunctionsClient({ token: async () => "t1.token", fetch: fetchImpl, sleep: async () => undefined });
  const created = await client.createFunction({ folderId: "b1g-folder", name: "wnd-site-site-1", labels: { app: "webnestdev", site_id: "site-1" } });
  assert.equal(created.id, "fn-1");
  const post = calls.find(call => call.method === "POST")!;
  assert.equal(post.url, "https://serverless-functions.api.cloud.yandex.net/functions/v1/functions");
  assert.deepEqual(post.body, { folderId: "b1g-folder", name: "wnd-site-site-1", labels: { app: "webnestdev", site_id: "site-1" } });
  assert.equal(post.auth, "Bearer t1.token");
});

test("создаёт версию из S3-пакета и ставит тег релиза", async () => {
  const { calls, fetchImpl } = fakeFetch(call => {
    if (call.url.endsWith("/functions/v1/versions") && call.method === "POST") return json({ id: "op-ver", done: true, response: { id: "ver-1" } });
    if (call.url.endsWith("/versions/ver-1:setTag")) return json({ id: "op-tag", done: true, response: {} });
    return json({ message: "unexpected" }, 404);
  });
  const client = createCloudFunctionsClient({ token: async () => "t1.token", fetch: fetchImpl, sleep: async () => undefined });
  const version = await client.createVersion({
    functionId: "fn-1",
    runtime: "nodejs22",
    entrypoint: "index.handler",
    memoryBytes: 134_217_728,
    executionTimeout: "15s",
    package: { bucketName: "bucket", objectName: "webnestdev/functions-packages/site-1/rel-1.zip", sha256: "abc" },
  });
  assert.equal(version.id, "ver-1");
  const versionCall = calls[0]!;
  assert.deepEqual(versionCall.body, {
    functionId: "fn-1",
    runtime: "nodejs22",
    entrypoint: "index.handler",
    resources: { memory: "134217728" },
    executionTimeout: "15s",
    package: { bucketName: "bucket", objectName: "webnestdev/functions-packages/site-1/rel-1.zip", sha256: "abc" },
  });
  await client.setTag("ver-1", "r-rel-1");
  const tagCall = calls.find(call => call.url.endsWith(":setTag"))!;
  assert.equal(tagCall.url, "https://serverless-functions.api.cloud.yandex.net/functions/v1/versions/ver-1:setTag");
  assert.deepEqual(tagCall.body, { tag: "r-rel-1" });
});

test("создаёт версию из content в base64 без бакета", async () => {
  const { calls, fetchImpl } = fakeFetch(call => {
    if (call.url.endsWith("/functions/v1/versions") && call.method === "POST") return json({ id: "op-ver", done: true, response: { id: "ver-2" } });
    return json({ message: "unexpected" }, 404);
  });
  const client = createCloudFunctionsClient({ token: async () => "t1.token", fetch: fetchImpl, sleep: async () => undefined });
  const content = Buffer.from("zip-bytes").toString("base64");
  const version = await client.createVersion({
    functionId: "fn-1",
    runtime: "nodejs22",
    entrypoint: "index.handler",
    memoryBytes: 134_217_728,
    executionTimeout: "15s",
    content,
  });
  assert.equal(version.id, "ver-2");
  const body = calls[0]!.body as Record<string, unknown>;
  assert.equal(body.content, content);
  assert.equal(body.package, undefined);
});

test("401 обновляет IAM-токен и повторяет запрос один раз", async () => {
  let refreshed = 0;
  let attempts = 0;
  const { fetchImpl } = fakeFetch(call => {
    if (call.auth === "Bearer old-token") {
      attempts += 1;
      return json({ message: "expired" }, 401);
    }
    return json({ functions: [{ id: "fn-1", name: "wnd-site-site-1" }] });
  });
  const client = createCloudFunctionsClient({
    token: async () => "old-token",
    refreshToken: async () => {
      refreshed += 1;
      return "new-token";
    },
    fetch: fetchImpl,
  });
  const list = await client.listFunctions("b1g-folder");
  assert.equal(list[0]!.id, "fn-1");
  assert.equal(attempts, 1);
  assert.equal(refreshed, 1);
});

test("ошибка API содержит статус и requestId, но не токен", async () => {
  const { fetchImpl } = fakeFetch(() => json({ message: "Permission denied", requestId: "req-123" }, 403));
  const client = createCloudFunctionsClient({ token: async () => "t1.secret-token", fetch: fetchImpl });
  await assert.rejects(
    () => client.deleteFunction("fn-1"),
    (error: unknown) =>
      error instanceof CloudApiError &&
      error.status === 403 &&
      error.requestId === "req-123" &&
      error.message.includes("req-123") &&
      !error.message.includes("t1.secret-token"),
  );
});

test("удаление отсутствующей версии/функции — не ошибка", async () => {
  const { calls, fetchImpl } = fakeFetch(() => json({ message: "not found" }, 404));
  const client = createCloudFunctionsClient({ token: async () => "t1.token", fetch: fetchImpl });
  await client.deleteVersion("ver-missing");
  await client.deleteFunction("fn-missing");
  await client.removeTag("ver-missing", "r-old");
  assert.equal(calls.length, 3);
  assert.ok(calls[0]!.url.endsWith("/versions/ver-missing?force=true"));
});

test("ошибка внутри операции Yandex превращается в CloudApiError", async () => {
  const { fetchImpl } = fakeFetch(() => json({ id: "op-1", done: true, error: { code: 9, message: "version is not ready" } }));
  const client = createCloudFunctionsClient({ token: async () => "t1.token", fetch: fetchImpl });
  await assert.rejects(() => client.deleteVersion("ver-1"), /version is not ready/);
});

test("вызов приватной функции идёт по тегу с Bearer-токеном", async () => {
  const { calls, fetchImpl } = fakeFetch(() => new Response(JSON.stringify({ statusCode: 200, body: "{}" }), { status: 200, headers: { "x-request-id": "req-invoke" } }));
  const client = createCloudFunctionsClient({ token: async () => "t1.token", fetch: fetchImpl });
  const result = await client.invoke({ functionId: "fn-1", tag: "r-rel-1", body: "{\"v\":1}", timeoutMs: 15_000 });
  assert.equal(result.status, 200);
  assert.equal(result.requestId, "req-invoke");
  assert.equal(calls[0]!.url, "https://functions.yandexcloud.net/fn-1?tag=r-rel-1");
  assert.equal(calls[0]!.auth, "Bearer t1.token");
  assert.deepEqual(calls[0]!.body, { v: 1 });
});

test("операция, которая не завершилась за отведённое время, — ошибка 504", async () => {
  const { fetchImpl } = fakeFetch(() => json({ id: "op-slow", done: false }));
  const client = createCloudFunctionsClient({
    token: async () => "t1.token",
    fetch: fetchImpl,
    operationTimeoutMs: 5,
    pollIntervalMs: 1,
    sleep: async () => undefined,
  });
  await assert.rejects(
    () => client.deleteVersion("ver-1"),
    (error: unknown) => error instanceof CloudApiError && error.status === 504,
  );
});
