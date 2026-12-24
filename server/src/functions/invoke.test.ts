import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import type { BuiltFunction } from "./build.js";

// Корень песочницы читается при импорте config.ts: задаём его до загрузки invoke.
const sandboxRoot = await mkdtemp(path.join(os.tmpdir(), "webnestdev-fn-invoke-"));
process.env.WEBNESTDEV_SANDBOX_DIR = sandboxRoot;
const { FunctionInvokeError, invokeFunction, dockerHostPathForSiteArtifact } = await import("./invoke.js");
const { DEFAULT_FUNCTIONS_NETWORK } = await import("./network.js");
const { hostPathFor } = await import("../sandbox/config.js");

after(() => rm(sandboxRoot, { recursive: true, force: true }));

const fn: BuiltFunction = {
  name: "hello",
  path: "/api/hello",
  methods: ["POST"],
  handler: "node:functions/hello.ts#handler",
  file: "index.mjs",
  bytes: 10,
  sha256: "x",
  timeoutMs: 2000,
  memoryMb: 128,
};

const request = {
  method: "POST",
  path: "/api/hello",
  query: { x: "1" },
  search: "?x=1",
  headers: { "content-type": "application/json" },
  bodyBase64: Buffer.from('{"name":"Ada"}').toString("base64"),
};

test("разбирает ответ исполнителя и не пропускает length/connection обратно", async () => {
  let args: string[] = [];
  let stdin = "";
  const response = await invokeFunction({
    artifactDir: "/srv/sites/demo/releases/abcdef01/.functions/hello",
    fn,
    request,
    projectId: "project-1",
    env: { TOKEN: "secret", PATH: "/evil" },
    run: async (nextArgs, _timeout, input) => {
      args = nextArgs;
      stdin = String(input ?? "");
      return {
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          ok: true,
          status: 201,
          headers: { "content-type": "text/plain", "content-length": "99", connection: "close" },
          body: Buffer.from("ok").toString("base64"),
        }),
      };
    },
  });
  assert.equal(response.status, 201);
  assert.equal(response.body.toString(), "ok");
  assert.equal(response.headers["content-length"], undefined);
  assert.equal(response.headers.connection, undefined);
  assert.ok(args.includes("-i"));
  assert.ok(args.includes("--read-only"));
  assert.equal(args[args.indexOf("--network") + 1], DEFAULT_FUNCTIONS_NETWORK, "функция не попадает в общий bridge");
  assert.ok(args.includes("-e"));
  assert.ok(args.includes("TOKEN=secret"));
  assert.equal(args.includes("PATH=/evil"), false);
  assert.match(args.join(" "), /\/workspace:ro/);
  assert.ok(args.includes("--allow-net"), "Node 25+ без --allow-net запрещает функции сеть");
  assert.ok(args.includes("--allow-fs-read=/workspace/index.mjs"));
  assert.match(stdin, /"bodyBase64"/);
});

test("монтирует CA клиентской БД и разрешает его чтение, не трогая релиз", async () => {
  const caFile = path.join(sandboxRoot, "pg-ca.crt");
  await writeFile(caFile, "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n");
  process.env.CLIENT_DB_CA_FILE = caFile;
  let args: string[] = [];
  try {
    await invokeFunction({
      artifactDir: "/srv/sites/demo/releases/abcdef01/.functions/hello",
      fn,
      request,
      projectId: "project-ca",
      run: async nextArgs => {
        args = nextArgs;
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({ ok: true, status: 200, headers: {}, body: Buffer.from("ok").toString("base64") }),
        };
      },
    });
  } finally {
    delete process.env.CLIENT_DB_CA_FILE;
  }
  const suffix = ":/workspace/.webnestdev-db-ca.crt:ro";
  const mountIndex = args.findIndex(arg => arg.endsWith(suffix));
  assert.ok(mountIndex > 0, "CA должен монтироваться в /workspace");
  const source = args[mountIndex]!.slice(0, -suffix.length);
  assert.equal(source, hostPathFor(path.join(sandboxRoot, ".secret-runtime-ca", "project-ca", "ca.crt")));
  assert.ok(args.includes("--allow-fs-read=/workspace/.webnestdev-db-ca.crt"));
  await assert.rejects(() => readFile(source), /ENOENT/, "временный CA удаляется после запуска");
});

test("возвращает задания из ответа функции для постановки в очередь", async () => {
  const response = await invokeFunction({
    artifactDir: "/srv/sites/demo/releases/abcdef01/.functions/hello",
    fn,
    request,
    projectId: "project-1",
    run: async () => ({
      code: 0,
      stderr: "",
      stdout: JSON.stringify({
        ok: true,
        status: 202,
        headers: {},
        body: Buffer.from("accepted").toString("base64"),
        jobs: [{ name: "send-receipt", idempotencyKey: "order:1", payload: { id: 1 } }],
      }),
    }),
  });
  assert.equal(response.status, 202);
  assert.deepEqual(response.jobs, [{ name: "send-receipt", idempotencyKey: "order:1", payload: { id: 1 } }]);
});

test("превращает ошибку исполнителя в 502 и не отдаёт сырой вывод как успех", async () => {
  await assert.rejects(
    () => invokeFunction({
      artifactDir: "/srv/sites/demo/releases/abcdef01/.functions/hello",
      fn,
      request,
      projectId: "project-1",
      env: { API_TOKEN: "super-secret-value", CUSTOM_VALUE: "another-hidden-secret" },
      run: async () => ({
        code: 1,
        stderr: "",
        stdout: JSON.stringify({ ok: false, error: "boom super-secret-value another-hidden-secret" }),
      }),
    }),
    (error: unknown) =>
      error instanceof FunctionInvokeError &&
      /boom/.test(error.message) &&
      error.statusCode === 502 &&
      !/super-secret-value/.test(error.message) &&
      !/another-hidden-secret/.test(error.message) &&
      /\*\*\*/.test(error.message),
  );
  await assert.rejects(
    () => invokeFunction({
      artifactDir: "/srv/sites/demo/releases/abcdef01/.functions/hello",
      fn,
      request,
      projectId: "project-1",
      env: { API_TOKEN: "super-secret-value", CUSTOM_VALUE: "another-hidden-secret" },
      run: async () => ({
        code: 1,
        stderr: "fatal super-secret-value another-hidden-secret",
        stdout: "",
      }),
    }),
    (error: unknown) =>
      error instanceof FunctionInvokeError &&
      /fatal/.test(error.message) &&
      !/super-secret-value/.test(error.message) &&
      !/another-hidden-secret/.test(error.message),
  );
});

test("не монтирует артефакт вне каталога сайтов", () => {
  assert.throws(
    () => dockerHostPathForSiteArtifact("/tmp/not-a-site"),
    (error: unknown) => error instanceof FunctionInvokeError,
  );
});
