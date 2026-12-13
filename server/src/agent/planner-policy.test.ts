import test from "node:test";
import assert from "node:assert/strict";
import { changesSomething } from "../agent-runtime.js";
import { plannerToolVisible } from "./planner-policy.js";

/** Planner mode must be read-only by construction, not only by instruction. */
test("every tool that writes is refused in planner mode", () => {
  for (const name of ["fs.write", "fs.edit", "fs.rename", "fs.delete", "terminal.start", "npm.install", "pip.install", "net.download", "git.add", "git.commit", "git.push", "git.pull", "database.env", "secrets.request", "preview.start", "preview.stop", "image.generate"]) {
    assert.equal(changesSomething(name, {}), true, name + " must be refused");
  }
});

test("reading the project stays possible", () => {
  for (const name of ["fs.list", "fs.read", "git.status", "git.diff", "git.log", "project.verify", "browser.inspect", "browser.perf", "plan.update", "database.status", "terminal.tail", "terminal.jobs", "design.theme"]) {
    assert.equal(changesSomething(name, {}), false, name + " must be allowed");
  }
});

test("unknown tools are denied by default, not allowed until someone adds them to a denylist", () => {
  assert.equal(changesSomething("future.write.tool", {}), true);
  assert.equal(changesSomething("terminal.stop", {}), true);
  assert.equal(changesSomething("project.test", {}), true);
});

test("browser execution and note writes are not planner reads", () => {
  for (const name of ["browser.open", "browser.runtime", "browser.scenario", "browser.screenshot", "note.remember"]) {
    assert.equal(plannerToolVisible(name), false, name);
    assert.equal(changesSomething(name, {}), true, name);
  }
  assert.equal(plannerToolVisible("browser.inspect"), true, "HTTP/HTML inspection is read-only");
});

test("design.theme reads without input but refuses tokens and create", () => {
  assert.equal(changesSomething("design.theme", {}), false);
  assert.equal(changesSomething("design.theme", { create: true }), true);
  assert.equal(changesSomething("design.theme", { tokens: { "--color-accent": "#000" } }), true);
});

test("terminal.exec is allowed only for inspection commands", () => {
  for (const command of ["ls -la", "cat src/index.ts", "grep -rn provider src", "grep -o provider src/app.ts", "git status --short", "git diff", "git log --oneline -5", "git branch --list", "git tag -l", "git remote -v", "git config --get user.name", "git stash list", "npm ls", "find . -name '*.ts'"]) {
    assert.equal(changesSomething("terminal.exec", { command }), false, command + " must be allowed");
  }
  for (const command of [
    "npm install",
    "npm run build",
    "rm -rf src",
    "echo hacked > src/index.ts",
    "cat a.ts | tee b.ts",
    "git commit -m wip",
    "git add -A",
    "git pull",
    "git fetch origin",
    "cat src/index.ts && rm src/index.ts",
    "mv src/a.ts src/b.ts",
    "python -c 'open(\"a\",\"w\")'",
    "curl https://example.com",
    "find . -delete",
    "find . -exec rm {} \\;",
    "git branch -D main",
    "git tag -d v1",
    "git config user.name x",
    "git remote add origin https://example.com/x.git",
    "git stash push",
    "git diff --output=patch.txt",
    "sort -o sorted.txt src/app.ts",
    "grep --pre 'cat' pattern src",
    "cat src/index.ts\nrm -rf src",
  ]) {
    assert.equal(changesSomething("terminal.exec", { command }), true, command + " must be refused");
  }
});

test("eslint и prettier не считаются чтением: они исполняют конфиг проекта", () => {
  for (const command of ["eslint src", "prettier --check src", "eslint --version"]) {
    assert.equal(changesSomething("terminal.exec", { command }), true, command + " must be refused in planner mode");
  }
});

test("чтение в терминале не считается изменением проекта и не запускает проверку", async () => {
  const { mutatesProject } = await import("./planner-policy.js");
  for (const command of ["ls -la", "cat package.json", "grep -rn preview src", "git status --short", "npm ls"]) {
    assert.equal(mutatesProject("terminal.exec", { command }), false, command + " must not trigger verification");
  }
  // Всё, что не доказано как чтение, по-прежнему проверяется: команда может писать файлы.
  for (const command of ["npm run build", "npm test", "node server/index.js", "touch src/app.ts"]) {
    assert.equal(mutatesProject("terminal.exec", { command }), true, command + " must trigger verification");
  }
  assert.equal(mutatesProject("fs.write", { path: "src/app.ts" }), true);
  assert.equal(mutatesProject("fs.read", { path: "src/app.ts" }), false);
});

test("project.memory is read-only except the explicit write action", () => {
  for (const action of ["read", "skeleton", "diff", undefined]) {
    assert.equal(changesSomething("project.memory", action ? { action } : {}), false, String(action) + " must be allowed");
  }
  assert.equal(changesSomething("project.memory", { action: "write" }), true);
});

test("net.request may read an API but not change it in planner mode", () => {
  assert.equal(changesSomething("net.request", { method: "GET", url: "https://example.com" }), false);
  assert.equal(changesSomething("net.request", { method: "HEAD", url: "https://example.com" }), false);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal(changesSomething("net.request", { method, url: "https://example.com" }), true, method + " must be refused");
  }
});

test("yandex.request reads but never writes the external account", () => {
  assert.equal(changesSomething("yandex.request", { method: "GET", path: "/x" }), false);
  assert.equal(changesSomething("yandex.request", { method: "HEAD", path: "/x" }), false);
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "post"]) {
    assert.equal(changesSomething("yandex.request", { method, path: "/x" }), true, method + " must be refused");
  }
});
