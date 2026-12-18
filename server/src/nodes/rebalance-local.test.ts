import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_NODE_ID = "local";
process.env.WEBNESTDEV_WORKSPACE_MODE = "local";
process.env.WEBNESTDEV_REBALANCE_PROJECTS = "1";
const root = await mkdtemp(path.join(tmpdir(), "rebalance-local-"));
const data = path.join(root, "data");
const workspaces = path.join(root, "workspaces");
process.env.WEBNESTDEV_DATA_DIR = data;
process.env.WEBNESTDEV_LOCAL_WORKSPACE_DIR = workspaces;
process.env.WEBNESTDEV_LOCAL_WORKSPACE_HOST_DIR = workspaces;

const { upsertNode } = await import("./node-store.js");
const { rebalanceOnce } = await import("./rebalance.js");
const { createProject } = await import("../project-store.js");

test("a local tick migrates only a project that has files on this node", async () => {
  try {
    const now = new Date().toISOString();
    const writeNode = (id: string, address: string, apiAddress: string, used: number) => upsertNode({
      id,
      address,
      apiAddress,
      workspaceMode: "local",
      status: "online",
      memoryTotalMb: 4096,
      memoryUsedMb: used,
      containers: 1,
      diskTotalMb: 90_000,
      diskFreeMb: 40_000,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await writeNode("local", "", "", 200);
    await writeNode("node-2", "10.0.0.5:8790", "10.0.0.5:8791", 200);
    const project = await createProject("переезд", undefined, "user-1", { node: "local" });
    assert.equal(project.node, "local");
    assert.equal(project.workspaceMode, "local");
    // После создания local стал тесным, node-2 остаётся свободной.
    await writeNode("local", "", "", 3600);

    const calls: Array<{ projectId: string; userId: string; to: string }> = [];
    const cold = Array.from({ length: 11 }, (_, index) => ({
      id: "cold-" + index,
      userId: "user-1",
      name: "холодный",
    }));
    const deps = {
      migrateProject: async (projectId: string, userId: string, targetNode: string) => {
        calls.push({ projectId, userId, to: targetNode });
        return { projectId, from: "local", to: targetNode, snapshotKey: "k", bytes: 10, workspaceEpoch: 1 };
      },
      // Активный проект идёт после 11 холодных: старый предел в 10 проектов его не видел.
      listProjects: async () => [...cold, { id: project.id, userId: "user-1", name: project.name }],
    };

    // Холодный проект без рабочей папки не мигрируется: снимать snapshot не с чего.
    assert.equal(await rebalanceOnce(() => undefined, deps), null);
    assert.equal(calls.length, 0);

    await mkdir(path.join(workspaces, project.id), { recursive: true });
    // workspaceBytes хранится в байтах: 5 ГиБ должны стать ~5120 МБ, а не 5 368 709 120 «МБ».
    const projectFile = path.join(data, "projects", project.id + ".json");
    const stored = JSON.parse(await readFile(projectFile, "utf8")) as Record<string, unknown>;
    await writeFile(projectFile, JSON.stringify({ ...stored, workspaceBytes: 5 * 1024 ** 3 }));
    const messages: string[] = [];
    const moved = await rebalanceOnce(message => messages.push(message), deps);
    assert.equal(moved?.projectId, project.id);
    assert.equal(moved?.from, "local");
    assert.equal(moved?.to, "node-2");
    assert.deepEqual(calls, [{ projectId: project.id, userId: "user-1", to: "node-2" }]);
    assert.match(messages.join("\n"), /перенесён с local на node-2/);
    assert.doesNotMatch(messages.join("\n"), /не перенесён/);
  } finally {
    await rm(root, { recursive: true, force: true });
    delete process.env.WEBNESTDEV_STORAGE;
    delete process.env.WEBNESTDEV_DATA_DIR;
    delete process.env.WEBNESTDEV_NODE_ID;
    delete process.env.WEBNESTDEV_WORKSPACE_MODE;
    delete process.env.WEBNESTDEV_LOCAL_WORKSPACE_DIR;
    delete process.env.WEBNESTDEV_LOCAL_WORKSPACE_HOST_DIR;
    delete process.env.WEBNESTDEV_REBALANCE_PROJECTS;
  }
});
