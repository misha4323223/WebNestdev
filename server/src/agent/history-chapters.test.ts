import assert from "node:assert/strict";
import test from "node:test";
import { CHAPTER_LIMITS, CHAPTERS_CHARS, chaptersEmpty, emptyChapters, mergeChapters, renderChapters } from "./history-chapters.js";

const cut = (requests: string[], answers: string[] = [], actions: string[] = [], tools: string[] = []) => ({ requests, answers, actions, tools });

test("глава хранит записи дословно и не пересказывает их", () => {
  const request = "Оплата через Robokassa, вариант B, шрифт Inter, тёмная палитра";
  const store = mergeChapters(undefined, cut([request], ["Итого: вариант B"], ["fs.edit src/App.tsx"]));
  assert.deepEqual(store.requests, [request]);
  assert.deepEqual(store.answers, ["Итого: вариант B"]);
  assert.deepEqual(store.actions, ["fs.edit src/App.tsx"]);
  // Повторное слияние с тем же материалом не создаёт пересказ и не дублирует запись.
  const again = mergeChapters(store, cut([request]));
  assert.deepEqual(again.requests, [request]);
});

test("квота оставляет новейшие записи и самую первую просьбу", () => {
  const requests = ["первая просьба", "вторая", "третья", "четвёртая", "пятая", "шестая", "седьмая", "восьмая"];
  const store = mergeChapters(undefined, cut(requests));
  assert.equal(store.requests.length, CHAPTER_LIMITS.requests);
  assert.equal(store.requests[0], "первая просьба");
  assert.equal(store.requests.at(-1), "восьмая");
  assert.ok(!store.requests.includes("вторая"));
});

test("пустые главы не занимают контекст", () => {
  assert.equal(renderChapters(undefined), "");
  assert.equal(renderChapters(emptyChapters()), "");
  assert.ok(chaptersEmpty(emptyChapters()));
});

test("рендер детерминирован: один набор фактов даёт один и тот же текст", () => {
  const store = mergeChapters(undefined, cut(["сделай лендинг"], ["готово: структура"], ["fs.write index.html"], ["fs.read index.html → 40 строк"]));
  const first = renderChapters(store);
  const second = renderChapters({ ...store });
  assert.equal(first, second);
  assert.ok(first.includes("сделай лендинг"));
  assert.ok(first.includes("fs.write index.html"));
  assert.ok(first.length <= CHAPTERS_CHARS + 400);
  // Ни счётчиков, ни времени: иначе блок менялся бы на каждом шаге и обнулял кэш префикса.
  assert.ok(!/\d{2}:\d{2}|\bвыброшено \d+ сообщений\b/.test(first));
});

test("записи не растут бесконечно при многих срезах", () => {
  let store = emptyChapters();
  for (let step = 0; step < 50; step++) {
    store = mergeChapters(store, cut(["просьба " + step], ["вывод " + step], ["fs.edit src/f" + step + ".ts"], ["fs.read src/f" + step + ".ts → строки 1–9"]));
  }
  assert.equal(store.requests.length, CHAPTER_LIMITS.requests);
  assert.equal(store.answers.length, CHAPTER_LIMITS.answers);
  assert.equal(store.actions.length, CHAPTER_LIMITS.actions);
  assert.equal(store.tools.length, CHAPTER_LIMITS.tools);
  assert.equal(store.requests[0], "просьба 0");
  assert.equal(store.requests.at(-1), "просьба 49");
});
