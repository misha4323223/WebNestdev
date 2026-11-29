import test from "node:test";
import assert from "node:assert/strict";
import type { ContextBudgetReport } from "./context-budget.js";
import { contextTrimLogLine } from "./context-trim-log.js";

const trimmed: ContextBudgetReport = {
  chars: 200000,
  overheadChars: 0,
  estimatedTokens: 55555,
  budgetTokens: 241808,
  messages: 30,
  maxMessages: 80,
  compacted: 342,
  dropped: 881,
  beforeChars: 1480000,
  beforeMessages: 1223,
  charsPerToken: 3.6,
  overTokens: true,
  overCount: true,
};

test("строка обрезки называет размер до, пределы и обе превышенные границы", () => {
  const line = contextTrimLogLine(1, trimmed);
  assert.match(line, /шаг 1: пришло 1223 сообщений\/1480000 знаков \(≈411112 ток\.\)/);
  assert.match(line, /предел 241808 ток\.\/80 сообщений/);
  assert.match(line, /превышено: токены\+счёт/);
  assert.match(line, /после — 30 сообщений\/55555 ток\./);
  assert.match(line, /сжато 342, выброшено 881/);
});

test("промт, который влез целиком, так и называется — без слов о сжатии", () => {
  const line = contextTrimLogLine(2, {
    ...trimmed,
    messages: 12,
    estimatedTokens: 30000,
    compacted: 0,
    dropped: 0,
    beforeChars: 108000,
    beforeMessages: 12,
    overTokens: false,
    overCount: false,
  });
  assert.match(line, /в пределах/);
  assert.doesNotMatch(line, /превышено/);
  assert.doesNotMatch(line, /сжато/);
  assert.doesNotMatch(line, /выброшено/);
});
