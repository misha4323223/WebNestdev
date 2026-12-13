import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
import { materializeFixture } from "./materialize.js";
import { EVAL_FIXTURES, fixtureForRepo, fixtureProblems, isProjectTask, tasksWithFixtures } from "./fixtures/index.js";
import { EVAL_TASKS } from "../tasks.js";

test("фикстуры каталога проходят проверку путей и состава", () => {
  assert.deepEqual(fixtureProblems(), []);
});

test("каждой задаче с фикстурой соответствует существующий репозиторий", () => {
  const tasks = tasksWithFixtures();
  assert.ok(tasks.length >= 8, "ожидается хотя бы восемь задач с фикстурой, сейчас " + tasks.length);
  for (const task of tasks) {
    if (isProjectTask(task.repo)) continue;
    assert.ok(fixtureForRepo(task.repo), task.id + ": фикстура не найдена");
  }
});

test("фикстура записывается в каталог проекта", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "eval-fixture-"));
  try {
    const written = await materializeFixture(root, EVAL_FIXTURES["landing-basic"]!);
    assert.deepEqual(written, ["app.js", "index.html", "package.json", "scripts/build.mjs", "styles.css"]);
    const html = await readFile(path.join(root, "index.html"), "utf8");
    assert.match(html, /Верста/);
    const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    assert.ok(manifest.scripts?.build, "у фикстуры должна быть команда build");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("путь с .. не выходит за пределы проекта", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "eval-fixture-"));
  try {
    await assert.rejects(
      materializeFixture(root, { files: { "../escape.txt": "x" } }),
      /за пределы|sandbox|проект/i,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("исходные тесты фикстуры mvp-orders зелёные до работы агента", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "eval-fixture-"));
  try {
    await materializeFixture(root, EVAL_FIXTURES["mvp-orders"]!);
    // Красные исходные тесты делают задачу нечестной: агент получает провал ещё до правки.
    await run(process.execPath, ["--test", "tests/*.test.mjs"], { cwd: root });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("у каждой живой задачи команды проверки есть в фикстуре", () => {
  for (const task of tasksWithFixtures()) {
    const fixture = fixtureForRepo(task.repo);
    if (!fixture) continue;
    const scripts = (JSON.parse(fixture.files["package.json"] ?? "{}") as { scripts?: Record<string, string> }).scripts ?? {};
    for (const command of task.verify) {
      const run = /^npm run ([\w:-]+)$/.exec(command);
      if (run) assert.ok(scripts[run[1]], task.id + ": в фикстуре нет скрипта " + run[1]);
    }
  }
});

test("у каждой живой задачи есть prompt без подсказок по реализации", () => {
  for (const task of EVAL_TASKS.filter(item => fixtureForRepo(item.repo))) {
    assert.ok(task.prompt.trim().length > 20, task.id + ": слишком короткий prompt");
    assert.ok(task.verify.length > 0, task.id + ": нет команд проверки");
  }
});
