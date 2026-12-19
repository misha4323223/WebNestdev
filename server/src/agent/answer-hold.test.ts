import test from "node:test";
import assert from "node:assert/strict";
import { createAnswerHold } from "./answer-hold.js";

test("придержанный текст уходит в панель только после release и одним куском", () => {
  const emitted: string[] = [];
  const hold = createAnswerHold(delta => emitted.push(delta));
  hold.hold("Готово");
  hold.hold(", проверено.");
  assert.deepEqual(emitted, [], "до решения рантайма текст в чат не попадает");
  hold.release();
  assert.deepEqual(emitted, ["Готово, проверено."]);
  hold.release();
  assert.deepEqual(emitted, ["Готово, проверено."], "повторный release не дублирует ответ");
});

test("отклонённый гейтом шаг не показывает свой ответ", () => {
  const emitted: string[] = [];
  const hold = createAnswerHold(delta => emitted.push(delta));
  hold.hold("Сайт готов и проверен.");
  hold.drop();
  hold.release();
  hold.hold("поздний кусок");
  hold.release();
  assert.deepEqual(emitted, [], "выброшенный текст не выходит даже после release");
});

test("пустой шаг ничего не отправляет", () => {
  const emitted: string[] = [];
  const hold = createAnswerHold(delta => emitted.push(delta));
  hold.release();
  assert.deepEqual(emitted, []);
});
