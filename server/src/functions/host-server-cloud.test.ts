import assert from "node:assert/strict";
import test from "node:test";
import type { HostingSite } from "../hosting/types.js";
import type { FunctionReleaseManifest } from "./build.js";
import { createFunctionsHostServer, type FunctionsHostDeps } from "./host-server.js";
import { resetFunctionResponseCacheForTests } from "./response-cache.js";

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
  functions: [{
    name: "hello", path: "/api/hello", methods: ["GET"],
    handler: "node:functions/hello.ts#handler", file: "index.mjs", bytes: 10, sha256: "x",
    timeoutMs: 5000, memoryMb: 128,
  }],
};

function deps(overrides: Partial<FunctionsHostDeps> = {}): FunctionsHostDeps {
  return {
    getSiteBySlug: async slug => (slug === "demo" ? site : null),
    getSite: async id => (id === site.id ? site : null),
    getDomainByHostname: async () => null,
    readManifest: async () => manifest,
    invoke: async () => ({ status: 200, headers: { "content-type": "text/plain" }, body: Buffer.from("ok") }),
    secrets: async () => ({ TOKEN: "secret" }),
    apiRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
    ...overrides,
  };
}

test("облачный исполнитель не занимает локальный слот Docker и получает сайт и релиз", async () => {
  resetFunctionResponseCacheForTests();
  let slots = 0;
  const received: { input?: Parameters<FunctionsHostDeps["invoke"]>[0] } = {};
  const app = createFunctionsHostServer(deps({
    resolveExecutor: async () => "cloud",
    acquireSlot: async () => {
      slots += 1;
      return () => undefined;
    },
    invoke: async input => {
      received.input = input;
      return { status: 200, headers: { "content-type": "text/plain" }, body: Buffer.from("cloud-ok") };
    },
  }));
  try {
    const response = await app.inject({ method: "GET", url: "/api/hello", headers: { host: "demo.host.nestdev.ru" } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body, "cloud-ok");
    assert.equal(slots, 0, "облачный вызов не должен занимать слот локального лимитера");
    assert.equal(received.input?.siteId, "site-1");
    assert.equal(received.input?.slug, "demo");
    assert.equal(received.input?.releaseId, "abcdef01");
    assert.ok(received.input?.artifactDir?.includes("abcdef01"));
  } finally {
    await app.close();
  }
});

test("локальный исполнитель по-прежнему занимает слот и освобождает его после ответа", async () => {
  resetFunctionResponseCacheForTests();
  let slots = 0;
  let released = 0;
  const app = createFunctionsHostServer(deps({
    resolveExecutor: async () => "local",
    acquireSlot: async () => {
      slots += 1;
      return () => {
        released += 1;
      };
    },
  }));
  try {
    const response = await app.inject({ method: "GET", url: "/api/hello", headers: { host: "demo.host.nestdev.ru" } });
    assert.equal(response.statusCode, 200);
    assert.equal(slots, 1);
    assert.equal(released, 1);
  } finally {
    await app.close();
  }
});
