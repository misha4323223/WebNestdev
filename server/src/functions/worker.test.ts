import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("./worker.mjs", import.meta.url));

test("worker завершается сразу после ответа, даже если функция оставила таймер", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "webnestdev-fn-worker-"));
  const moduleFile = path.join(root, "handler.mjs");
  await writeFile(moduleFile, [
    "export async function handler() {",
    "  setInterval(() => {}, 1000);",
    "  return { status: 200, headers: { 'x-test': 'ok' }, body: 'готово' };",
    "}",
    "",
  ].join("\n"));
  const started = Date.now();
  const child = spawn(process.execPath, [worker], {
    env: {
      ...process.env,
      WEBNESTDEV_FUNCTION_MODULE: moduleFile,
      WEBNESTDEV_FUNCTION_EXPORT: "handler",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", chunk => { stdout += String(chunk); });
  child.stderr.on("data", chunk => { stderr += String(chunk); });
  child.stdin.end(JSON.stringify({ method: "GET", path: "/", query: {}, search: "", headers: {}, bodyBase64: "" }));
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      // 5 секунд: заведомо меньше 10 секунд простоя pg.Pool, но с запасом на медленный раннер.
      const timer = setTimeout(() => reject(new Error("worker не завершился за 5 с: " + stderr)), 5000);
      child.once("exit", exitCode => {
        clearTimeout(timer);
        resolve(exitCode);
      });
      child.once("error", reject);
    });
    assert.equal(code, 0, stderr);
    assert.ok(Date.now() - started < 5000, "ответ не должен ждать таймер пула или функции");
    const response = JSON.parse(stdout) as { ok: boolean; status: number; headers: Record<string, string>; body: string };
    assert.equal(response.ok, true);
    assert.equal(response.status, 200);
    assert.equal(response.headers["x-test"], "ok");
    assert.equal(Buffer.from(response.body, "base64").toString("utf8"), "готово");
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    await rm(root, { recursive: true, force: true });
  }
});
