import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ChatMessage } from "../types.js";
import {
  SPEC_HEAD_CHARS,
  SPEC_MESSAGE_CHARS,
  SPEC_PATH,
  SPEC_TAIL_CHARS,
  appendSpec,
  isLongSpec,
  replaceLastUserMessage,
  specEntry,
  specPromptText,
} from "./spec-file.js";

const at = new Date("2026-12-11T09:30:00Z");

test("порог длинного ТЗ совпадает с пределом сообщения", () => {
  assert.equal(isLongSpec("a".repeat(SPEC_MESSAGE_CHARS)), false);
  assert.equal(isLongSpec("a".repeat(SPEC_MESSAGE_CHARS + 1)), true);
});

test("полный текст дописывается в .nestdev/SPEC.md с датой UTC, старое не стирается", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "spec-file-"));
  try {
    const first = "ТЗ-1 " + "а".repeat(50);
    const second = "ТЗ-2 " + "б".repeat(50);
    assert.equal(await appendSpec(root, first, at), SPEC_PATH);
    assert.equal(await appendSpec(root, second, at), SPEC_PATH);
    const text = await readFile(path.join(root, SPEC_PATH), "utf8");
    assert.match(text, /# Полные технические задания/);
    assert.match(text, /ТЗ от 2026-12-11 09:30 UTC/);
    assert.ok(text.includes(first) && text.includes(second), "оба задания на месте");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("тот же текст повторно не дублируется: возобновлённый запуск не раздувает файл", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "spec-file-"));
  try {
    const text = "ТЗ " + "в".repeat(100);
    await appendSpec(root, text, at);
    await appendSpec(root, text, at);
    const stored = await readFile(path.join(root, SPEC_PATH), "utf8");
    assert.equal(stored.split("ТЗ от").length - 1, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("в контекст идут начало, хвост и путь, а середина — нет", () => {
  const value = "НАЧАЛО" + "x".repeat(SPEC_MESSAGE_CHARS) + "СЕРЕДИНА-МАРКЕР" + "y".repeat(SPEC_TAIL_CHARS) + "КОНЕЦ";
  const prompt = specPromptText(value);
  assert.ok(prompt.startsWith("НАЧАЛО"));
  assert.ok(prompt.endsWith("КОНЕЦ"));
  assert.ok(prompt.includes(SPEC_PATH), "модель знает, где полный текст");
  assert.equal(prompt.includes("СЕРЕДИНА-МАРКЕР"), false, "середина не тратит контекст");
  assert.ok(prompt.length <= SPEC_HEAD_CHARS + SPEC_TAIL_CHARS + 500);
});

test("меняется только последнее сообщение пользователя", () => {
  const messages: ChatMessage[] = [
    { role: "user", content: "первое" },
    { role: "assistant", content: "ответ" },
    { role: "user", content: "длинное" },
  ];
  const next = replaceLastUserMessage(messages, "короткое");
  assert.deepEqual(next.map(message => message.content), ["первое", "ответ", "короткое"]);
  assert.equal(messages[2].content, "длинное", "исходный массив не меняется");
});

test("запись с датой отделена пустой строкой", () => {
  assert.equal(specEntry("текст", at), "\n## ТЗ от 2026-12-11 09:30 UTC\n\nтекст\n");
});
