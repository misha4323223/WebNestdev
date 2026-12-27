import test from "node:test";
import assert from "node:assert/strict";
import { filterProjectsBySearch } from "./project-search.js";

const projects = [
  { id: "p1", name: "Интернет-магазин" },
  { id: "p2", name: "Лендинг" },
  { id: "shop-3", name: "Портфолио" },
];

test("поиск по названию и id без учёта регистра", () => {
  assert.deepEqual(filterProjectsBySearch(projects, "магаз").map(item => item.id), ["p1"]);
  assert.deepEqual(filterProjectsBySearch(projects, "ЛЕНДИНГ").map(item => item.id), ["p2"]);
  assert.deepEqual(filterProjectsBySearch(projects, "SHOP").map(item => item.id), ["shop-3"]);
  assert.deepEqual(filterProjectsBySearch(projects, "  ").map(item => item.id), ["p1", "p2", "shop-3"]);
  assert.equal(filterProjectsBySearch(projects, undefined).length, 3);
});

test("SQL-подобная строка — просто строка, совпадений нет", () => {
  assert.deepEqual(filterProjectsBySearch(projects, "' OR 1=1--"), []);
});
