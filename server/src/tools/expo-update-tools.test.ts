import test from "node:test";
import assert from "node:assert/strict";
import { listChannelsArgs, listUpdatesArgs, rollbackArgs, updateArgs } from "./expo-update-tools.js";

/**
 * Аргументы EAS CLI собираются в одном месте: ошибка в них — это либо неинтерактивный вопрос,
 * который вешает контейнер, либо неэкранированное сообщение, которое ломает команду.
 */

test("expo.update публикует бандл в канал и не спрашивает в консоли", () => {
  assert.deepEqual(updateArgs({ channel: "production", platform: "all" }), [
    "update", "--channel", "production", "--platform", "all", "--non-interactive", "--json",
  ]);
  const withMessage = updateArgs({ channel: "preview", platform: "android", message: "fix header" });
  assert.deepEqual(withMessage.slice(-2), ["--message", "'fix header'"]);
});

test("сообщение с кавычкой остаётся одним аргументом", () => {
  const args = updateArgs({ channel: "production", platform: "ios", message: "it's fine" });
  assert.equal(args[args.length - 1], "'it'\\''s fine'");
});

test("expo.updates читает каналы и историю обновлений", () => {
  assert.deepEqual(listChannelsArgs(), ["channel:list", "--non-interactive", "--json"]);
  assert.deepEqual(listUpdatesArgs({ channel: "production", limit: 5 }), [
    "update:list", "--limit", "5", "--non-interactive", "--json", "--channel", "production",
  ]);
  assert.deepEqual(listUpdatesArgs({ limit: 3 }), ["update:list", "--limit", "3", "--non-interactive", "--json"]);
});

test("откат называет канал и не переспрашивает", () => {
  assert.deepEqual(rollbackArgs({ channel: "production" }), [
    "update:rollback", "--channel", "production", "--non-interactive", "--json",
  ]);
  assert.deepEqual(rollbackArgs({ channel: "production", platform: "android" }).slice(-2), ["--platform", "android"]);
});
