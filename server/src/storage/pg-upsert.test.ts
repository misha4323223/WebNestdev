import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { upsertToInsert } from "./pg.js";

/**
 * YDB-оператор `UPSERT` превращается в PostgreSQL `INSERT ... ON CONFLICT`. Ключ конфликта
 * берётся из таблицы `PK_BY_TABLE`; если таблицы там нет, получается `ON CONFLICT ()` —
 * синтаксическая ошибка, и запись не доходит до базы. Так ответы знакомства не появлялись в
 * админке: таблица была, а строк в ней не было ни одной.
 */

const dir = path.dirname(fileURLToPath(import.meta.url));
const serverSrc = path.resolve(dir, "..");

async function sourceFiles(directory: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) out.push(...await sourceFiles(full));
    else if (full.endsWith(".ts") && !full.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

test("UPSERT по таблице знакомства получает ключ конфликта user_id", () => {
  const sql = upsertToInsert(
    "UPSERT INTO \"webnestdev_onboarding_answers\"\n" +
    "  (user_id,role,level,build,goal,idea,project_name,source,created_at,updated_at)\n" +
    "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
  );
  assert.match(sql, /^INSERT INTO "webnestdev_onboarding_answers"/);
  assert.match(sql, /ON CONFLICT \("user_id"\) DO UPDATE SET/);
  assert.doesNotMatch(sql, /ON CONFLICT \(\)/);
});

test("каждая таблица из UPSERT есть в списке ключей конфликта", async () => {
  const pgSource = await readFile(path.join(dir, "pg.ts"), "utf8");
  const start = pgSource.indexOf("const PK_BY_TABLE");
  const block = pgSource.slice(start, pgSource.indexOf("};", start));
  const known = new Set([...block.matchAll(/^\s*([a-z_]+):/gm)].map(match => match[1]));

  const used = new Set<string>();
  for (const file of await sourceFiles(serverSrc)) {
    const text = await readFile(file, "utf8");
    let at = 0;
    while ((at = text.indexOf("UPSERT INTO", at)) !== -1) {
      const table = text.slice(at, at + 220).match(/getTable\("([a-z_]+)"\)/)?.[1];
      if (table) used.add(table);
      at += "UPSERT INTO".length;
    }
  }

  assert.ok(used.size > 0, "в исходниках есть UPSERT");
  const missing = [...used].filter(name => !known.has(name)).sort();
  assert.deepEqual(missing, [], "без ключа конфликта остались: " + missing.join(", "));
});
