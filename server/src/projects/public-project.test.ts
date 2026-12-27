import test from "node:test";
import assert from "node:assert/strict";
import { publicProject } from "./public-project.js";
import type { Project } from "../project-store.js";

const base: Project = {
  id: "p1",
  name: "Проект",
  icon: "globe",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  userId: "u1",
  node: "node-2",
  workspaceMode: "local",
  workspaceEpoch: 7,
  workspaceBytes: 12345,
  snapshotKey: "webnestdev/projects/u1/p1/snapshots/x.tar.gz",
  snapshotAt: "2026-01-02T00:00:00.000Z",
  github: {
    owner: "o",
    name: "r",
    fullName: "o/r",
    defaultBranch: "main",
    url: "https://github.com/o/r",
  },
};

const membership = {
  accessRole: "owner" as const,
  shared: false,
  ownerId: "u1",
  ownerEmail: null,
  organizationId: null,
  organizationName: null,
};

test("публичный проект не содержит ключ бэкапа и внутренние поля", () => {
  const view = publicProject(base, membership) as unknown as Record<string, unknown>;
  assert.equal(view.hasSnapshot, true);
  assert.equal(view.icon, "globe");
  for (const hidden of ["snapshotKey", "snapshotAt", "userId", "node", "workspaceBytes", "workspaceMode", "workspaceEpoch", "github"]) {
    assert.equal(view[hidden], undefined, hidden + " не должен попадать в ответ");
  }
});

test("hasSnapshot false, когда бэкапа нет; иконка не добавляется пустой", () => {
  const view = publicProject({ ...base, snapshotKey: undefined, icon: undefined }, membership);
  assert.equal(view.hasSnapshot, false);
  assert.equal("icon" in view, false);
});
