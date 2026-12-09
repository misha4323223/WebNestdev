import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { AGENT_FEATURE_ENV } from "./features.js";

/**
 * Compose передаёт в контейнер только перечисленные переменные — молчаливая потеря настроек,
 * которая уже случалась с AGENT_REPO_MAP. Тест держит список явным: новая настройка агента,
 * добавленная в код, без строки в compose просто не доедет до сервера, и заметить это можно
 * было только на живой VM.
 */
const composePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../docker-compose.yml");

/** Переменные, которые рантайм читает из окружения, а не только флаги возможностей. */
const RUNTIME_ENV = [
  "AGENT_CONTEXT_TOKENS_PAID",
  "AGENT_CONTEXT_TOKENS_FREE",
  "AGENT_CONTEXT_MAX_MESSAGES_PAID",
  "AGENT_CONTEXT_MAX_MESSAGES_FREE",
  "AGENT_CONTEXT_OUTPUT_RESERVE",
  "AGENT_MAX_STEPS",
  "AGENT_MAX_STEP_WINDOWS",
  "AGENT_SOFT_STEP_RATIO",
  "AGENT_MAX_CONCURRENT_RUNS",
  "AGENT_HISTORY_LOAD_MESSAGES",
];

test("каждая настройка агента из кода названа в docker-compose", () => {
  const compose = readFileSync(composePath, "utf8");
  const missing = [...Object.values(AGENT_FEATURE_ENV), ...RUNTIME_ENV]
    .filter(name => !new RegExp("^\\s+" + name + ":", "m").test(compose));
  assert.deepEqual(missing, [], "в compose нет строк — значение из .env не дойдёт до контейнера");
});

test("новые предохранители включены по умолчанию, но отключаются нулём", () => {
  const compose = readFileSync(composePath, "utf8");
  for (const name of ["AGENT_READ_CACHE_TRIM_RESET", "AGENT_EDIT_HINT", "AGENT_WORK_JOURNAL", "AGENT_PROMPT_SLIM", "AGENT_GIT_HOST_HINT"]) {
    assert.match(compose, new RegExp(name + ": \\$\\{" + name + ":-1\\}"), name + " включён по умолчанию");
  }
});
