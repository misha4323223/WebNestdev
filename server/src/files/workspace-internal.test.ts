import test from "node:test";
import assert from "node:assert/strict";
import { internalWorkspaceDir, isInternalWorkspaceName } from "./workspace-internal.js";

test("служебные папки определяются по имени и в любом сегменте пути", () => {
  assert.equal(isInternalWorkspaceName(".git"), true);
  assert.equal(isInternalWorkspaceName(".webnestdev"), true);
  assert.equal(isInternalWorkspaceName(".gitignore"), false);
  assert.equal(isInternalWorkspaceName(".env.example"), false);
  assert.equal(isInternalWorkspaceName("git"), false);
  assert.equal(internalWorkspaceDir("."), null);
  assert.equal(internalWorkspaceDir("src/app.ts"), null);
  assert.equal(internalWorkspaceDir(".git"), ".git");
  assert.equal(internalWorkspaceDir("packages/web/.git/config"), ".git");
  assert.equal(internalWorkspaceDir(".webnestdev/screenshots/a.png"), ".webnestdev");
  assert.equal(internalWorkspaceDir("a\\.git\\HEAD"), ".git");
});
