import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { ReleaseCloudDeployment } from "../../hosting/cloud-deployments.js";
import { FunctionCapacityError } from "../function-limiter.js";
import { FunctionInvokeError, type FunctionRequest } from "../invoke.js";
import type { CloudFunctionsClient } from "./api.js";
import type { CloudFunctionsConfig } from "./config.js";
import {
  CloudInvokeError,
  invokeCloudFunction,
  invokeSiteFunction,
  resolveFunctionExecutor,
  type SiteFunctionInvocation,
} from "./executor.js";

const config: CloudFunctionsConfig = {
  enabled: true,
  folderId: "b1g-folder",
  saKey: JSON.stringify({ id: "k", service_account_id: "s", private_key: "x" }),
  bucket: "bucket",
  prefix: "functions-packages",
  siteSlugs: ["demo"],
  fallbackLocal: true,
};

const deployment: ReleaseCloudDeployment = {
  releaseId: "rel-1",
  siteId: "site-1",
  functionId: "fn-1",
  versionId: "ver-1",
  versionTag: "r-rel-1",
  runtime: "nodejs22",
  memoryMb: 256,
  timeoutMs: 10_000,
  packageBucket: "bucket",
  packageObject: "prefix/site-1/rel-1.zip",
  packageSha256: "abc",
  status: "ready",
  error: "",
  updatedAt: "2026-12-24T00:00:00.000Z",
};

const request: FunctionRequest = {
  method: "GET",
  path: "/api/hello",
  query: {},
  search: "",
  headers: {},
  bodyBase64: "",
};

const fn = { name: "hello", handler: "node:functions/hello.ts#handler", timeoutMs: 5000, memoryMb: 256 };

function input(overrides: Partial<SiteFunctionInvocation> = {}): SiteFunctionInvocation {
  return {
    artifactDir: "/tmp/artifact",
    fn,
    request,
    env: { SECRET_TOKEN: "top-secret-value-1" },
    projectId: "project-1",
    siteId: "site-1",
    slug: "demo",
    releaseId: "rel-1",
    ...overrides,
  };
}

test("resolveFunctionExecutor: выключено, вне allowlist или без готовой привязки — local", async () => {
  const lookup = async () => deployment;
  assert.equal((await resolveFunctionExecutor({ siteId: "site-1", slug: "demo", releaseId: "rel-1" }, { config: { ...config, enabled: false }, deployment: lookup })).mode, "local");
  assert.equal((await resolveFunctionExecutor({ siteId: "site-1", slug: "other", releaseId: "rel-1" }, { config, deployment: lookup })).mode, "local");
  assert.equal((await resolveFunctionExecutor({ siteId: "site-1", slug: "demo", releaseId: "rel-1" }, { config, deployment: async () => null })).mode, "local");
  assert.equal((await resolveFunctionExecutor({ siteId: "site-1", slug: "demo", releaseId: "rel-1" }, { config, deployment: async () => ({ ...deployment, status: "creating" }) })).mode, "local");
  assert.equal((await resolveFunctionExecutor({ siteId: "site-2", slug: "demo", releaseId: "rel-1" }, { config, deployment: lookup })).mode, "local");
  const ready = await resolveFunctionExecutor({ siteId: "site-1", slug: "demo", releaseId: "rel-1" }, { config, deployment: lookup });
  assert.equal(ready.mode, "cloud");
  assert.equal(ready.deployment?.functionId, "fn-1");
});

test("invokeSiteFunction: без привязки вызывает локальный исполнитель", async () => {
  let localCalls = 0;
  let cloudCalls = 0;
  const result = await invokeSiteFunction(input(), {
    config,
    deployment: async () => null,
    local: async () => {
      localCalls += 1;
      return { status: 200, headers: {}, body: Buffer.from("local") };
    },
    invokeCloud: async () => {
      cloudCalls += 1;
      return { status: 200, headers: {}, body: Buffer.from("cloud") };
    },
  });
  assert.equal(result.body.toString(), "local");
  assert.equal(localCalls, 1);
  assert.equal(cloudCalls, 0);
});

test("invokeSiteFunction: готовая привязка вызывает облако, локальный Docker не трогается", async () => {
  let localCalls = 0;
  const received: { deployment?: ReleaseCloudDeployment } = {};
  const result = await invokeSiteFunction(input(), {
    config,
    deployment: async () => deployment,
    local: async () => {
      localCalls += 1;
      return { status: 200, headers: {}, body: Buffer.from("local") };
    },
    invokeCloud: async cloudInput => {
      received.deployment = cloudInput.deployment;
      return { status: 200, headers: {}, body: Buffer.from("cloud") };
    },
  });
  assert.equal(result.body.toString(), "cloud");
  assert.equal(localCalls, 0);
  assert.equal(received.deployment?.functionId, "fn-1");
});

test("invokeSiteFunction: сбой облака (сеть/перегрузка) повторяется локально при fallback", async () => {
  for (const error of [
    new CloudInvokeError("Yandex Cloud Functions не ответил", 504, true),
    new FunctionCapacityError(),
  ]) {
    let localCalls = 0;
    const result = await invokeSiteFunction(input(), {
      config,
      deployment: async () => deployment,
      local: async () => {
        localCalls += 1;
        return { status: 200, headers: {}, body: Buffer.from("local") };
      },
      invokeCloud: async () => {
        throw error;
      },
    });
    assert.equal(result.body.toString(), "local");
    assert.equal(localCalls, 1);
  }
});

test("invokeSiteFunction: ошибка кода функции и выключенный fallback не повторяются локально", async () => {
  let localCalls = 0;
  await assert.rejects(
    () => invokeSiteFunction(input(), {
      config,
      deployment: async () => deployment,
      local: async () => {
        localCalls += 1;
        return { status: 200, headers: {}, body: Buffer.from("local") };
      },
      invokeCloud: async () => {
        throw new CloudInvokeError("boom", 502, false);
      },
    }),
    (error: unknown) => error instanceof FunctionInvokeError && error.message === "boom",
  );
  await assert.rejects(
    () => invokeSiteFunction(input(), {
      config: { ...config, fallbackLocal: false },
      deployment: async () => deployment,
      local: async () => {
        localCalls += 1;
        return { status: 200, headers: {}, body: Buffer.from("local") };
      },
      invokeCloud: async () => {
        throw new CloudInvokeError("timeout", 504, true);
      },
    }),
    /timeout/,
  );
  assert.equal(localCalls, 0);
});

function fakeClient(invoke: CloudFunctionsClient["invoke"]): CloudFunctionsClient {
  const unused = async () => {
    throw new Error("not used");
  };
  return {
    listFunctions: async () => [],
    createFunction: async () => ({ id: "fn" }),
    createVersion: async () => ({ id: "ver" }),
    setTag: async () => undefined,
    removeTag: async () => undefined,
    deleteVersion: async () => undefined,
    deleteFunction: async () => undefined,
    invoke,
  };
}

test("invokeCloudFunction: конверт уходит в функцию по тегу, ответ и задания разбираются", async () => {
  let sent: { functionId: string; tag: string; body: string; timeoutMs: number } | null = null;
  const inner = {
    ok: true,
    status: 202,
    headers: { "content-type": "application/json", "set-cookie": "sid=1" },
    bodyBase64: Buffer.from("облако").toString("base64"),
    jobs: [{ name: "notify", payload: { a: 1 } }],
  };
  const client = fakeClient(async value => {
    sent = value;
    return {
      status: 200,
      requestId: "req-1",
      text: JSON.stringify({ statusCode: 200, body: JSON.stringify(inner), isBase64Encoded: false }),
    };
  });
  const result = await invokeCloudFunction({ fn, request, env: { SECRET_TOKEN: "top-secret-value-1", WEBNESTDEV_X: "no" }, deployment, config }, client);
  assert.equal(result.status, 202);
  assert.equal(result.headers["set-cookie"], "sid=1");
  assert.equal(result.body.toString("utf8"), "облако");
  assert.deepEqual(result.jobs, [{ name: "notify", payload: { a: 1 } }]);
  assert.equal(sent!.functionId, "fn-1");
  assert.equal(sent!.tag, "r-rel-1");
  assert.ok(sent!.timeoutMs >= 10_000);
  const envelope = JSON.parse(sent!.body) as { v: number; kind: string; functionName: string; env: Record<string, string>; request: { bodyBase64: string } };
  assert.equal(envelope.v, 1);
  assert.equal(envelope.kind, "http");
  assert.equal(envelope.functionName, "hello");
  assert.equal(envelope.env.SECRET_TOKEN, "top-secret-value-1");
  assert.equal(envelope.env.WEBNESTDEV_X, undefined);
});

test("invokeCloudFunction: прямой JSON-конверт в теле ответа Yandex разбирается без обёртки", async () => {
  const envelope = {
    ok: true,
    status: 200,
    headers: { "content-type": "text/plain" },
    bodyBase64: Buffer.from("ответ облака").toString("base64"),
  };
  const client = fakeClient(async () => ({ status: 200, requestId: "req-2", text: JSON.stringify(envelope) }));
  const result = await invokeCloudFunction({ fn, request, env: {}, deployment, config }, client);
  assert.equal(result.status, 200);
  assert.equal(result.headers["content-type"], "text/plain");
  assert.equal(result.body.toString("utf8"), "ответ облака");
});

test("invokeCloudFunction: HTTP-ответы Yandex превращаются в понятные ошибки", async () => {
  const call = (invoke: CloudFunctionsClient["invoke"]) =>
    invokeCloudFunction({ fn, request, env: { SECRET_TOKEN: "top-secret-value-1" }, deployment, config }, fakeClient(invoke));

  await assert.rejects(() => call(async () => ({ status: 429, text: "", requestId: "" })), FunctionCapacityError);
  await assert.rejects(() => call(async () => ({ status: 503, text: "", requestId: "" })), FunctionCapacityError);

  await assert.rejects(
    () => call(async () => ({ status: 403, text: "{\"errorMessage\":\"Permission denied\"}", requestId: "req-403" })),
    (error: unknown) => error instanceof CloudInvokeError && error.statusCode === 502 && !error.retryable && error.message.includes("req-403"),
  );
  await assert.rejects(
    () => call(async () => ({ status: 504, text: "", requestId: "req-504" })),
    (error: unknown) => error instanceof CloudInvokeError && error.statusCode === 504 && error.retryable,
  );
  await assert.rejects(
    () => call(async () => {
      throw new Error("Yandex Cloud Functions не ответил за 15 с");
    }),
    (error: unknown) => error instanceof CloudInvokeError && error.statusCode === 504 && error.retryable,
  );

  const handlerError = await call(async () => ({
    status: 200,
    requestId: "",
    text: JSON.stringify({ body: JSON.stringify({ ok: false, error: "boom top-secret-value-1" }) }),
  })).catch(error => error as CloudInvokeError);
  assert.ok(handlerError instanceof CloudInvokeError);
  assert.equal(handlerError.retryable, false);
  assert.ok(handlerError.message.includes("boom"));
  assert.ok(!handlerError.message.includes("top-secret-value-1"), "секрет из env вычищается из текста ошибки");
  assert.ok(handlerError.message.includes("***"));

  await assert.rejects(
    () => call(async () => ({ status: 200, requestId: "", text: "not json" })),
    (error: unknown) => error instanceof CloudInvokeError && error.statusCode === 502,
  );
});

test("invokeCloudFunction: тело запроса больше 1 МиБ отклоняется до вызова", async () => {
  let invoked = 0;
  await assert.rejects(
    () => invokeCloudFunction({
      fn,
      request: { ...request, method: "POST", bodyBase64: Buffer.alloc(1024 * 1024 + 1).toString("base64") },
      env: {},
      deployment,
      config,
    }, fakeClient(async () => {
      invoked += 1;
      return { status: 200, text: "", requestId: "" };
    })),
    (error: unknown) => error instanceof FunctionInvokeError && error.statusCode === 413,
  );
  assert.equal(invoked, 0);
});

test("invokeCloudFunction: для DATABASE_URL в конверт добавляются публичный хост PgBouncer и CA", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "wnd-cloud-db-"));
  const caFile = path.join(dir, "pg-ca.crt");
  const pem = "-----BEGIN CERTIFICATE-----\nMIIBcloud\n-----END CERTIFICATE-----\n";
  writeFileSync(caFile, pem);
  let sentBody = "";
  const client = fakeClient(async value => {
    sentBody = value.body;
    const inner = { ok: true, status: 200, headers: {}, bodyBase64: "" };
    return { status: 200, requestId: "req-1", text: JSON.stringify({ statusCode: 200, body: JSON.stringify(inner) }) };
  });
  await invokeCloudFunction({
    fn,
    request,
    env: {
      DATABASE_URL: "postgres://tenant_x:password@10.0.0.4:6432/app?sslmode=verify-full&sslrootcert=/workspace/.webnestdev-db-ca.crt",
      SECRET_TOKEN: "top-secret-value-1",
    },
    deployment,
    config: { ...config, dbPublicHost: "db.nestdev.ru", dbCaFile: caFile },
  }, client);
  const envelope = JSON.parse(sentBody) as { env: Record<string, string> };
  assert.equal(envelope.env.CLIENT_DB_PUBLIC_HOST, "db.nestdev.ru");
  assert.equal(Buffer.from(envelope.env.CLIENT_DB_CA_PEM_B64, "base64").toString("utf8"), pem);
  assert.ok(envelope.env.DATABASE_URL.startsWith("postgres://tenant_x:"));
});
