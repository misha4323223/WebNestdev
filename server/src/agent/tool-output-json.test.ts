import test from "node:test";
import assert from "node:assert/strict";
import { shrinkJson } from "./tool-output-json.js";

test("длинная строка внутри объекта режется, но JSON остаётся разбираемым", () => {
  const output = { ok: true, stdout: "start" + "ы".repeat(50000) + "error: last line" };
  const shrunk = shrinkJson(output, 6000);
  assert.ok(shrunk, "структура нашлась");
  assert.ok(shrunk.length <= 6000, "в пределах лимита: " + shrunk.length);
  const parsed = JSON.parse(shrunk) as { ok: boolean; stdout: string };
  // Форма ответа сохранена: модель видит тот же объект с тем же полем.
  assert.equal(parsed.ok, true);
  assert.match(parsed.stdout, /^start/);
  assert.match(parsed.stdout, /error: last line$/);
  assert.match(parsed.stdout, /сокращено \d+ символов/);
});

test("длинный массив сохраняет первые элементы и говорит, сколько скрыто", () => {
  const output = { ok: true, matches: Array.from({ length: 500 }, (_, index) => "src/file-" + index + ".ts") };
  const shrunk = shrinkJson(output, 1500);
  assert.ok(shrunk);
  assert.ok(shrunk.length <= 1500, "в пределах лимита: " + shrunk.length);
  const parsed = JSON.parse(shrunk) as { matches: (string | { _note: string })[] };
  assert.ok(parsed.matches.length > 1);
  const note = parsed.matches[parsed.matches.length - 1];
  assert.ok(typeof note === "object" && /элементов не показаны/.test(note._note));
});

test("поля и типы не меняются: числа, флаги и ключи остаются на месте", () => {
  const output = { ok: false, code: 1, path: "src/main.ts", nested: { retries: 2, note: "готово" } };
  assert.equal(shrinkJson(output, 4000), JSON.stringify(output));
});

test("глубокая вложенность и неструктурированный вывод не притворяются JSON", () => {
  let deep: Record<string, unknown> = { end: true };
  for (let level = 0; level < 40; level++) deep = { child: deep };
  const shrunk = shrinkJson(deep, 400);
  assert.ok(shrunk, "глубина укладывается в лимит за счёт пометки");
  assert.ok(shrunk.length <= 400);
  assert.doesNotThrow(() => JSON.parse(shrunk));
  assert.match(shrunk, /вложенность глубже/);
  // Строка — не объект: структурной обрезки для неё нет, вызывающий режет её по краям.
  assert.equal(shrinkJson("просто текст без полей", 10), undefined);
});
