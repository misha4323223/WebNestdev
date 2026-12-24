import assert from "node:assert/strict";
import { copyFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROUTER_SOURCE = fileURLToPath(new URL("./adapter/router.mjs", import.meta.url));

const manifest = {
  version: 1,
  runtime: "node",
  functions: [
    { name: "hello", path: "/api/hello", methods: ["GET", "POST"], handler: "node:functions/hello.ts#handler", file: "index.mjs", timeoutMs: 5000, memoryMb: 256 },
  ],
  jobs: [
    { name: "nightly", handler: "node:jobs/nightly.ts#handler", file: "index.mjs", timeoutMs: 30_000, memoryMb: 256 },
  ],
};

async function makePackage() {
  const dir = await mkdtemp(path.join(tmpdir(), "wnd-router-test-"));
  await copyFile(ROUTER_SOURCE, path.join(dir, "index.js"));
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  await mkdir(path.join(dir, "functions", "hello"), { recursive: true });
  await writeFile(path.join(dir, "functions", "hello", "index.mjs"), `
globalThis.__wndRouterLoads = (globalThis.__wndRouterLoads || 0) + 1;
export async function handler(request) {
  if (request.path === "/api/fail") throw new Error("boom " + (process.env.SECRET_TOKEN || ""));
  return {
    status: 201,
    headers: { "content-type": "application/json", "x-ok": "1", "bad\\r\\n": "x", "x-bad-value": "a\\nb" },
    body: JSON.stringify({
      path: request.path,
      query: request.query,
      search: request.search,
      body: request.body.toString("utf8"),
      secret: process.env.SECRET_TOKEN ?? null,
      reserved: process.env.WEBNESTDEV_FUNCTION_MODULE ?? null,
    }),
    jobs: [{ name: "notify", payload: { ok: true } }],
  };
}
`);
  await mkdir(path.join(dir, "jobs", "nightly"), { recursive: true });
  await writeFile(path.join(dir, "jobs", "nightly", "index.mjs"), `
export async function handler(request) {
  return "job:" + request.method + ":" + request.body.toString("utf8");
}
`);
  return dir;
}

async function loadRouter(dir: string) {
  return await import(pathToFileURL(path.join(dir, "index.js")).href) as {
    handler: (event: { body?: string; isBase64Encoded?: boolean }) => Promise<{ statusCode: number; body: string; headers: Record<string, string> }>;
  };
}

test("router вызывает функцию по конверту и возвращает конверт ответа с заданиями", async () => {
  const dir = await makePackage();
  delete process.env.SECRET_TOKEN;
  delete process.env.WEBNESTDEV_FUNCTION_MODULE;
  try {
    const router = await loadRouter(dir);
    const response = await router.handler({
      body: JSON.stringify({
        v: 1,
        kind: "http",
        functionName: "hello",
        request: {
          method: "POST",
          path: "/api/hello",
          query: { x: "1" },
          search: "?x=1",
          headers: { "content-type": "text/plain" },
          bodyBase64: Buffer.from("привет").toString("base64"),
        },
        env: { SECRET_TOKEN: "top-secret-value-1", WEBNESTDEV_FUNCTION_MODULE: "/etc/passwd" },
      }),
      isBase64Encoded: false,
    });
    assert.equal(response.statusCode, 200);
    const outer = JSON.parse(response.body) as { ok: boolean; status: number; headers: Record<string, string>; bodyBase64: string; jobs: unknown[] };
    assert.equal(outer.ok, true);
    assert.equal(outer.status, 201);
    assert.equal(outer.headers["x-ok"], "1");
    assert.equal(outer.headers["bad\r\n"], undefined);
    assert.equal(outer.headers["x-bad-value"], undefined);
    const inner = JSON.parse(Buffer.from(outer.bodyBase64, "base64").toString("utf8")) as Record<string, unknown>;
    assert.equal(inner.path, "/api/hello");
    assert.deepEqual(inner.query, { x: "1" });
    assert.equal(inner.search, "?x=1");
    assert.equal(inner.body, "привет");
    assert.equal(inner.secret, "top-secret-value-1");
    assert.equal(inner.reserved, null, "WEBNESTDEV_* из конверта не переопределяются");
    assert.deepEqual(outer.jobs, [{ name: "notify", payload: { ok: true } }]);
  } finally {
    delete process.env.SECRET_TOKEN;
    await rm(dir, { recursive: true, force: true });
  }
});

test("router выполняет фоновое задание из секции jobs", async () => {
  const dir = await makePackage();
  try {
    const router = await loadRouter(dir);
    const response = await router.handler({
      body: JSON.stringify({
        v: 1,
        kind: "job",
        functionName: "nightly",
        request: { method: "JOB", path: "/__job__", query: {}, search: "", headers: {}, bodyBase64: Buffer.from("{\"a\":1}").toString("base64") },
        env: {},
      }),
    });
    const outer = JSON.parse(response.body) as { ok: boolean; status: number; bodyBase64: string };
    assert.equal(outer.ok, true);
    assert.equal(outer.status, 200);
    assert.equal(Buffer.from(outer.bodyBase64, "base64").toString("utf8"), "job:JOB:{\"a\":1}");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ошибка функции не раскрывает секреты env и приходит как ok:false", async () => {
  const dir = await makePackage();
  try {
    const router = await loadRouter(dir);
    const response = await router.handler({
      body: JSON.stringify({
        v: 1,
        kind: "http",
        functionName: "hello",
        request: { method: "GET", path: "/api/fail", query: {}, search: "", headers: {}, bodyBase64: "" },
        env: { SECRET_TOKEN: "top-secret-value-1" },
      }),
    });
    const outer = JSON.parse(response.body) as { ok: boolean; error: string };
    assert.equal(outer.ok, false);
    assert.ok(outer.error.includes("boom"));
    assert.ok(outer.error.includes("***"));
    assert.ok(!outer.error.includes("top-secret-value-1"));
    assert.equal(response.statusCode, 200, "внешний HTTP Yandex всегда 200, ошибка внутри конверта");
  } finally {
    delete process.env.SECRET_TOKEN;
    await rm(dir, { recursive: true, force: true });
  }
});

test("неизвестная функция и смена env: модуль перезагружается только при новом env", async () => {
  const dir = await makePackage();
  (globalThis as { __wndRouterLoads?: number }).__wndRouterLoads = 0;
  try {
    const router = await loadRouter(dir);
    const call = (secret: string) => router.handler({
      body: JSON.stringify({
        v: 1,
        kind: "http",
        functionName: "hello",
        request: { method: "GET", path: "/api/hello", query: {}, search: "", headers: {}, bodyBase64: "" },
        env: { SECRET_TOKEN: secret },
      }),
    });
    await call("first-secret-value");
    await call("first-secret-value");
    assert.equal((globalThis as { __wndRouterLoads?: number }).__wndRouterLoads, 1);
    const reloaded = JSON.parse((await call("second-secret-value")).body) as { ok: boolean; bodyBase64: string };
    assert.equal(reloaded.ok, true);
    assert.equal(JSON.parse(Buffer.from(reloaded.bodyBase64, "base64").toString("utf8")).secret, "second-secret-value");
    assert.equal((globalThis as { __wndRouterLoads?: number }).__wndRouterLoads, 2);

    const missing = JSON.parse((await router.handler({
      body: JSON.stringify({
        v: 1, kind: "http", functionName: "nope",
        request: { method: "GET", path: "/api/nope", query: {}, search: "", headers: {}, bodyBase64: "" },
        env: {},
      }),
    })).body) as { ok: boolean; error: string };
    assert.equal(missing.ok, false);
    assert.ok(missing.error.includes("не найдена"));
  } finally {
    delete process.env.SECRET_TOKEN;
    delete (globalThis as { __wndRouterLoads?: number }).__wndRouterLoads;
    await rm(dir, { recursive: true, force: true });
  }
});
