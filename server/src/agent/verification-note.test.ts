import test from "node:test";
import assert from "node:assert/strict";
import { UNVERIFIED_NOTE_PREFIX, verificationWaivedNotice, withUnverifiedNote } from "./verification-note.js";

test("пометка называет причину и стоит отдельным абзацем", () => {
  assert.equal(
    withUnverifiedNote("Кнопка исправлена.", "сборка не запускалась"),
    "Кнопка исправлена.\n\n" + UNVERIFIED_NOTE_PREFIX + "сборка не запускалась.",
  );
});

test("модель уже сказала о непроверенной работе — второй пометки нет", () => {
  assert.equal(withUnverifiedNote("Готово, но сборку не запускал.", "нет сети"), "Готово, но сборку не запускал.");
});

test("пустой ответ не остаётся без пометки", () => {
  assert.equal(
    withUnverifiedNote("", "мобильное приложение не собиралось"),
    UNVERIFIED_NOTE_PREFIX + "мобильное приложение не собиралось.",
  );
});

test("пустая причина не добавляет пометку", () => {
  assert.equal(withUnverifiedNote("  Готово.  ", "   "), "Готово.");
});

test("заметка после отказа от проверки закрывает гейт", () => {
  const notice = verificationWaivedNotice("сборка требует токена EAS и сети");
  assert.match(notice, /VERIFICATION WAIVED FOR THIS RUN/);
  assert.match(notice, /токена EAS/);
  assert.match(notice, /не claim|do not claim/i);
});
