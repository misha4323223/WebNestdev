#!/usr/bin/env node
/**
 * Проверка внутренних ссылок в документации: markdown-ссылки на файлы должны вести на
 * существующие файлы. Внешние адреса, якоря и mailto пропускаются. Скрипт без зависимостей:
 * он работает в eval-песочнице и в CI, где ставить пакеты не нужно.
 *
 *   node scripts/check-doc-links.mjs
 *   node scripts/check-doc-links.mjs --require docs/CANARY.md
 */
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const REQUIRED = (() => {
  const flag = process.argv.indexOf("--require");
  return flag === -1 ? [] : process.argv.slice(flag + 1).filter(item => !item.startsWith("--"));
})();

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else if (entry.name.endsWith(".md")) files.push(full);
  }
  return files;
}

const problems = [];
for (const required of REQUIRED) {
  try {
    await stat(path.join(ROOT, required));
  } catch {
    problems.push("нет файла " + required);
  }
}

const files = [path.join(ROOT, "README.md"), ...(await walk(path.join(ROOT, "docs")).catch(() => []))];
for (const file of files) {
  let text = "";
  try {
    text = await readFile(file, "utf8");
  } catch {
    continue;
  }
  const relative = path.relative(ROOT, file);
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const target = match[1];
    if (/^(https?:|mailto:|#|<)/i.test(target)) continue;
    const clean = target.split("#")[0].split("?")[0];
    if (!clean) continue;
    const resolved = path.resolve(path.dirname(file), clean);
    try {
      await stat(resolved);
    } catch {
      problems.push(relative + ": ссылка ведёт в никуда: " + target);
    }
  }
}

if (problems.length) {
  console.error("DOC LINKS FAIL:\n" + problems.join("\n"));
  process.exit(1);
}
console.log("DOC LINKS OK: " + files.length + " файлов, обязательных " + REQUIRED.length);
