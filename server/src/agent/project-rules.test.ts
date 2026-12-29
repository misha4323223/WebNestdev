import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MAX_PROJECT_RULES_CHARS, projectRulesText, readProjectRules } from "./project-rules.js";

async function root() {
  return mkdtemp(path.join(tmpdir(), "wnd-rules-"));
}

test("AGENTS.md читается и важнее CLAUDE.md", async () => {
  const dir = await root();
  await writeFile(path.join(dir, "AGENTS.md"), "# Правила\n- Отвечай кратко.\n");
  await writeFile(path.join(dir, "CLAUDE.md"), "- Старые правила.\n");
  const snapshot = await readProjectRules(dir);
  assert.equal(snapshot.status, "loaded");
  assert.equal(snapshot.path, "AGENTS.md");
  const text = projectRulesText(snapshot);
  assert.match(text, /PROJECT RULES \(from AGENTS\.md/);
  assert.match(text, /Отвечай кратко/);
  assert.doesNotMatch(text, /Старые правила/);
  assert.match(text, /take priority over project rules/);
});

test("без AGENTS.md читается CLAUDE.md", async () => {
  const dir = await root();
  await writeFile(path.join(dir, "CLAUDE.md"), "Проверка: npm run build\r\n");
  const snapshot = await readProjectRules(dir);
  assert.equal(snapshot.status, "loaded");
  assert.equal(snapshot.path, "CLAUDE.md");
  assert.equal(snapshot.text, "Проверка: npm run build");
});

test("без файлов правил блок пустой", async () => {
  const dir = await root();
  const snapshot = await readProjectRules(dir);
  assert.equal(snapshot.status, "missing");
  assert.equal(projectRulesText(snapshot), "");
});

test("большой файл правил обрезается и честно говорит об этом", async () => {
  const dir = await root();
  await writeFile(path.join(dir, "AGENTS.md"), "а".repeat(MAX_PROJECT_RULES_CHARS + 500));
  const snapshot = await readProjectRules(dir);
  assert.equal(snapshot.status, "loaded");
  assert.equal(snapshot.truncated, true);
  assert.equal(snapshot.chars, MAX_PROJECT_RULES_CHARS);
  const text = projectRulesText(snapshot);
  assert.match(text, /Правила обрезаны/);
  assert.match(text, /fs\.read/);
});

test("файл с секретом не попадает в контекст", async () => {
  const dir = await root();
  // Ключ собирается из частей, чтобы не хранить в репозитории строку, похожую на настоящий токен.
  await writeFile(path.join(dir, "AGENTS.md"), "Токен: " + "ghp_" + "A".repeat(36) + "\n");
  const snapshot = await readProjectRules(dir);
  assert.equal(snapshot.status, "skipped");
  const text = projectRulesText(snapshot);
  assert.match(text, /пропущен/);
  assert.match(text, /секрет/);
  assert.doesNotMatch(text, /ghp_/);
});

test("символическая ссылка вместо файла правил не читается", async () => {
  const dir = await root();
  const outside = path.join(dir, "outside.md");
  const project = path.join(dir, "project");
  await writeFile(outside, "чужие правила");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(project);
  await symlink(outside, path.join(project, "AGENTS.md"));
  const snapshot = await readProjectRules(project);
  assert.equal(snapshot.status, "missing");
});
