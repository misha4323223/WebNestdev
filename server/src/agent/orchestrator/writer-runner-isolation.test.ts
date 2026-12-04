import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AgentRunRequest } from "../../types.js";
import type { Provider, ProviderChunk } from "../../provider.js";
import { createWriterRunner } from "./writer-runner.js";
import type { PreparedWriterWorkspace, WriterPatch } from "./writer-workspace.js";

/**
 * The two writers run in parallel, so one shared queue of responses would hand A's answer to B.
 * This provider keys its script by the assignment named in the system prompt instead.
 */
function providerForTwoWriters(steps: Record<string, ProviderChunk[][]>): Provider {
  const seen: Record<string, number> = { A: 0, B: 0 };
  return {
    async *stream(messages) {
      const user = messages.find(message => message.role === "user")?.content ?? "";
      const key = user.includes("«A»") ? "A" : "B";
      const chunks = steps[key]?.[seen[key]] ?? [];
      seen[key] += 1;
      for (const chunk of chunks) yield chunk;
    },
  };
}

const request = {
  projectId: "p",
  userId: "u",
  messages: [{ role: "user", content: "сделай две страницы" }],
} as AgentRunRequest;

test("исполнители идут в отдельных копиях и сливаются патчами", async () => {
  const dirs = await Promise.all([
    mkdtemp(path.join(os.tmpdir(), "writer-a-")),
    mkdtemp(path.join(os.tmpdir(), "writer-b-")),
  ]);
  const roots: string[] = [];
  const merged: WriterPatch[][] = [];
  try {
    const provider = providerForTwoWriters({
      A: [
        [{ type: "tool_call", call: { id: "1", name: "fs.write", arguments: { path: "src/a.txt", content: "A" } } }],
        [{ type: "text", text: '{"ok":true,"summary":"A готов"}' }],
      ],
      B: [
        [{ type: "tool_call", call: { id: "2", name: "fs.write", arguments: { path: "src/b.txt", content: "B" } } }],
        [{ type: "text", text: '{"ok":true,"summary":"B готов"}' }],
      ],
    });
    const runner = createWriterRunner({
      provider,
      model: "test",
      runId: "run",
      request,
      emit: () => {},
      execute: async (call, context) => {
        const target = path.join(context.root as string, String((call.arguments as { path: string }).path));
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, String((call.arguments as { content: string }).content));
        return { ok: true };
      },
      workspace: {
        prepare: async (index, files): Promise<PreparedWriterWorkspace> => {
          roots.push(dirs[index]);
          return {
            root: dirs[index],
            before: new Map(files.map(file => [file, null])),
            dispose: async () => {},
          };
        },
        merge: async patches => {
          merged.push(patches);
          return { merged: patches.map(patch => patch.file), conflicts: [] };
        },
      },
    });
    const results = await runner({
      task: "сделай две страницы",
      assignments: [
        { title: "A", files: ["src/a.txt"], instructions: "сделай A" },
        { title: "B", files: ["src/b.txt"], instructions: "сделай B" },
      ],
    });
    assert.equal(results.length, 2);
    assert.ok(results.every(result => result.ok && result.isolation === "cow"));
    assert.deepEqual(results.map(result => result.changedFiles), [["src/a.txt"], ["src/b.txt"]]);
    assert.deepEqual(merged.map(patches => patches.map(patch => patch.file)), [["src/a.txt"], ["src/b.txt"]]);
    assert.notEqual(roots[0], roots[1], "каждый исполнитель получил свой корень");
    assert.equal(await readFile(path.join(dirs[0], "src/a.txt"), "utf8"), "A");
    assert.equal(await readFile(path.join(dirs[1], "src/b.txt"), "utf8"), "B");
  } finally {
    await Promise.all(dirs.map(dir => rm(dir, { recursive: true, force: true })));
  }
});
