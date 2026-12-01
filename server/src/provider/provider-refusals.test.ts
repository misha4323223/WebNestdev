import assert from "node:assert/strict";
import test from "node:test";
import { refusalLabel, refusalShape } from "./provider-refusals.js";

// Тексты взяты из настоящих ответов каталога Polza, а не придуманы: именно они раньше
// выглядели одинаково — «Некорректный запрос» без причины.
test("имя инструмента с точкой распознаётся как отказ формы", () => {
  assert.equal(
    refusalShape('Validation: Function at index 0 has an invalid name: "fs.grep". Only a-z, A-Z, 0-9, underscores, and dashes are allowed.'),
    "tool-name",
  );
  assert.equal(
    refusalShape("Invalid 'tools[0].function.name': string does not match pattern."),
    "tool-name",
  );
  assert.equal(refusalShape('{"error":{"code":"BAD_REQUEST","message":"Некорректный запрос.","metadata":{"raw":"invalid name: \\"terminal.exec\\""}}}'), "tool-name");
});

test("неподдерживаемые инструменты, картинки и рассуждения различаются", () => {
  assert.equal(refusalShape("this model does not support tools"), "tools-unsupported");
  assert.equal(refusalShape("image input is not supported"), "images");
  assert.equal(refusalShape("reasoning_effort is not supported for this model"), "reasoning");
  assert.equal(refusalShape('{"code":"too_big","maximum":100,"path":["messages"]}'), "messages");
});

test("непонятный отказ остаётся unknown, а не превращается в догадку", () => {
  assert.equal(refusalShape(""), "unknown");
  assert.equal(refusalShape("Поле provider.max_price должно быть объектом"), "unknown");
  assert.equal(refusalShape("Некорректный запрос."), "unknown");
});

test("подпись отказа читается человеком", () => {
  assert.match(refusalLabel("tool-name"), /имя инструмента/);
  assert.match(refusalLabel("unknown"), /не распознана/);
});
