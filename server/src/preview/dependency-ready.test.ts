import test from "node:test";
import assert from "node:assert/strict";
import { dependencyCacheMiss, dependencyCacheHit, dependencyReadyCommand } from "./dependency-cache.js";

const hash = "a".repeat(64);

/**
 * Проверка готовности зависимостей не должна ставить пакеты: после правки она достаточно
 * часто повторяется, и `npm install` на каждый круг стоил 44 секунды впустую.
 */
test("проверка готовности спрашивает маркер и ничего не устанавливает", () => {
  const command = dependencyReadyCommand(hash);
  assert.match(command, /node_modules\/\.webnestdev-deps/);
  assert.match(command, /webnestdev-deps: cached/);
  assert.match(command, /webnestdev-deps: missing/);
  assert.doesNotMatch(command, /npm (ci|install)/);
});

test("проверка готовности не принимает произвольную строку вместо хэша", () => {
  assert.throws(() => dependencyReadyCommand('a"; rm -rf /'));
  assert.throws(() => dependencyReadyCommand("not-a-hash"));
});

test("ответы кэша различают «готово» и «нужна установка»", () => {
  assert.equal(dependencyCacheHit("webnestdev-deps: cached"), true);
  assert.equal(dependencyCacheMiss("webnestdev-deps: cached"), false);
  assert.equal(dependencyCacheHit("webnestdev-deps: missing"), false);
  assert.equal(dependencyCacheMiss("webnestdev-deps: missing"), true);
});
