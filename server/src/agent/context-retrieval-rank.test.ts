import test from "node:test";
import assert from "node:assert/strict";
import { anchorFiles, contextTokens, rankCandidateFiles } from "./context-retrieval-rank.js";

test("русская задача даёт токены, а не пустой набор", () => {
  const tokens = contextTokens("Почини кнопку «Сохранить» на форме заказа");
  assert.ok(tokens.has("почини"), [...tokens].join(" "));
  assert.ok(tokens.has("кнопку"), [...tokens].join(" "));
  assert.ok(tokens.has("сохранить"), [...tokens].join(" "));
  assert.ok(tokens.has("заказа"), [...tokens].join(" "));
  // Символы пути остаются словом: `src/orders-api.ts` не должен распадаться на куски.
  assert.ok(contextTokens("src/orders-api.ts").has("src/orders-api.ts"));
});

test("файл, совпавший со словом задачи, стоит выше остальных", () => {
  const files = [
    "src/components/Button.tsx",
    "src/orders/orders-api.ts",
    "src/utils/date.ts",
  ];
  const ranked = rankCandidateFiles(files, "исправь orders api в заказах", 8);
  assert.equal(ranked[0].file, "src/orders/orders-api.ts");
  assert.ok(ranked[0].hits > 0);
  // Остальные файлы в ответ не попадают: ориентиры — фолбэк, а не постоянный префикс.
  assert.equal(ranked.length, 1);
});

test("без совпадений выбираются одни и те же ориентиры проекта", () => {
  const files = [
    "src/components/Button.tsx",
    "src/deep/nested/helper.ts",
    "src/main.ts",
    "package.json",
    "README.md",
    "vite.config.ts",
    "src/main.test.ts",
  ];
  const ranked = rankCandidateFiles(files, "почини кнопку", 8);
  assert.deepEqual(ranked.map(item => item.file), [
    "package.json",
    "README.md",
    "vite.config.ts",
    "src/main.ts",
    "src/components/Button.tsx",
    "src/deep/nested/helper.ts",
  ]);
  // Тест не считается точкой входа: читать его вместо исходника бесполезно.
  assert.ok(!ranked.some(item => item.file.endsWith(".test.ts")));
  // Детерминированность: тот же набор файлов — тот же контекст, иначе кэш провайдера сбрасывался бы.
  assert.deepEqual(anchorFiles(files, 8), anchorFiles([...files].reverse(), 8));
});

test("пустая задача не ломает выбор: остаются ориентиры в пределах лимита", () => {
  const files = ["a.ts", "b.ts", "c.ts"];
  const ranked = rankCandidateFiles(files, "", 2);
  assert.deepEqual(ranked.map(item => item.file), ["a.ts", "b.ts"]);
});
