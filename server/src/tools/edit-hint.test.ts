import test from "node:test";
import assert from "node:assert/strict";
import { editMissHint, nearestFragment } from "./edit-hint.js";

const file = [
  "import { useState } from \"react\";",
  "",
  "export function App() {",
  "  const [open, setOpen] = useState(false);",
  "  return (",
  "    <button onClick={() => setOpen(!open)}>",
  "      Меню",
  "    </button>",
  "  );",
  "}",
].join("\n");

test("промах только в отступах находит точные строки", () => {
  const nearest = nearestFragment(file, "const [open, setOpen] = useState(false);\n  return (");
  assert.ok(nearest);
  assert.equal(nearest.startLine, 3, "строки 1-based, окно расширено на строку контекста");
  assert.equal(nearest.endLine, 6);
  assert.equal(nearest.score, 1);
  assert.match(nearest.snippet, /useState\(false\)/);
});

test("частичное совпадение всё равно даёт подсказку с номерами строк", () => {
  const nearest = nearestFragment(file, "  const [open, setOpen] = useState(true);\n  return (");
  assert.ok(nearest);
  assert.ok(nearest.score >= 0.5);
  assert.ok(nearest.startLine >= 3 && nearest.startLine <= 5);
});

test("промах в одной строке тоже получает подсказку", () => {
  const simple = "function a() {\n  return 1;\n}\n";
  const nearest = nearestFragment(simple, "  return 2;");
  assert.ok(nearest, "строка с другой цифрой — всё ещё ближайший фрагмент");
  assert.equal(nearest.startLine, 1, "окно с контекстом вокруг найденной строки");
  assert.ok(nearest.score >= 0.6);
  assert.match(nearest.snippet, /return 1;/);
});

test("совсем другой фрагмент подсказки не получает", () => {
  assert.equal(nearestFragment(file, "export async function main() {\n  await run();\n}"), null);
  assert.equal(nearestFragment("", "что-то"), null);
  assert.equal(editMissHint(file, "совсем другое\nи ещё строка"), "");
});

test("подсказка оформлена как фрагмент с номерами строк", () => {
  const hint = editMissHint(file, "    <button onClick={() => setOpen(!open)}>\n      Меню\n    </b>");
  assert.match(hint, /Ближайший фрагмент — строки \d+–\d+:/);
  assert.match(hint, /```/);
  assert.match(hint, /дословного совпадения/);
});
