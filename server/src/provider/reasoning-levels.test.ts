import assert from "node:assert/strict";
import test from "node:test";
import { reasoningLevelLogLine, resetReasoningLevelLog, wireReasoningEffort } from "./reasoning-levels.js";

test("DeepSeek получает high вместо medium, остальные уровни без изменений", () => {
  assert.equal(wireReasoningEffort("medium", "deepseek/deepseek-v4.1-flash-1017"), "high");
  assert.equal(wireReasoningEffort("low", "deepseek/deepseek-v4.1-flash-1017"), "low");
  assert.equal(wireReasoningEffort("high", "deepseek/deepseek-v4.1-flash-1017"), "high");
  assert.equal(wireReasoningEffort("max", "deepseek/deepseek-v4.1-flash-1017"), "max");
});

test("другие модели получают ровно запрошенный уровень, max — как high", () => {
  assert.equal(wireReasoningEffort("medium", "openai/gpt-oss-20b"), "medium");
  assert.equal(wireReasoningEffort("medium", "qwen/qwen3-235b"), "medium");
  assert.equal(wireReasoningEffort("max", "openai/gpt-oss-20b"), "high");
});

test("лог пишет фактический уровень и только при смене", () => {
  resetReasoningLevelLog();
  const line = reasoningLevelLogLine("https://polza.ai/api/v1", "deepseek/deepseek-v4.1-flash", "medium", "high");
  assert.equal(line, "[reasoning] deepseek/deepseek-v4.1-flash: medium → high (у DeepSeek нет medium)");
  assert.equal(reasoningLevelLogLine("https://polza.ai/api/v1", "deepseek/deepseek-v4.1-flash", "medium", "high"), null);
  assert.equal(
    reasoningLevelLogLine("https://polza.ai/api/v1", "deepseek/deepseek-v4.1-flash", "low", "low"),
    "[reasoning] deepseek/deepseek-v4.1-flash: low",
  );
  assert.equal(
    reasoningLevelLogLine("https://polza.ai/api/v1", "openai/gpt-oss-20b", "max", "high"),
    "[reasoning] openai/gpt-oss-20b: max → high (модель не принимает max)",
  );
});
