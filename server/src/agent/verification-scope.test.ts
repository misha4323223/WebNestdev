import test from "node:test";
import assert from "node:assert/strict";
import { insideDirectory, separateChangeScope, separateScopeNotice, separateScopeReason } from "./verification-scope.js";

test("правка одного Expo-приложения в подкаталоге не относится к веб-проверке", () => {
  const scope = separateChangeScope(["mobile/App.tsx", "./mobile/src/api.ts"], ["mobile"]);
  assert.ok(scope, "область должна быть отдельной");
  assert.deepEqual(scope.directories, ["mobile"]);
  assert.deepEqual(scope.files, ["mobile/App.tsx", "mobile/src/api.ts"]);
  assert.match(separateScopeNotice(scope), /WEB VERIFICATION NOT APPLICABLE/);
  assert.match(separateScopeNotice(scope), /mobile\//);
  assert.match(separateScopeNotice(scope), /project\.check with dir/);
  assert.match(separateScopeReason(scope), /mobile\//);
  assert.match(separateScopeReason(scope), /веб-сборка/);
});

test("один изменённый файл веб-корня возвращает обычный конвейер", () => {
  // Пропустить настоящую сборку из-за соседней мобильной правки нельзя.
  assert.equal(separateChangeScope(["mobile/App.tsx", "src/App.tsx"], ["mobile"]), null);
  assert.equal(separateChangeScope(["mobile/App.tsx", "index.html"], ["mobile"]), null);
  assert.equal(separateChangeScope(["package.json"], ["mobile"]), null);
});

test("приложение в корне проекта — это и есть веб-проверка", () => {
  assert.equal(separateChangeScope(["src/App.tsx"], [""]), null);
  assert.equal(separateChangeScope(["src/App.tsx"], ["."]), null);
  assert.equal(separateChangeScope(["src/App.tsx"], ["", "mobile"]), null);
});

test("без найденных приложений и без изменений отдельной области нет", () => {
  assert.equal(separateChangeScope(["src/App.tsx"], []), null);
  assert.equal(separateChangeScope([], ["mobile"]), null);
  assert.equal(separateChangeScope(["   "], ["mobile"]), null);
});

test("путь с .. не считается правкой отдельного приложения", () => {
  assert.equal(insideDirectory("mobile/../src/App.tsx", "mobile"), false);
  assert.equal(insideDirectory("mobile/src/App.tsx", "mobile"), true);
  assert.equal(insideDirectory("mobile-other/App.tsx", "mobile"), false);
  assert.equal(separateChangeScope(["mobile/../src/App.tsx"], ["mobile"]), null);
});

test("несколько отдельных приложений перечисляются в одной заметке", () => {
  const scope = separateChangeScope(["mobile/App.tsx", "apps/admin/src/main.tsx"], ["mobile", "apps/admin"]);
  assert.ok(scope);
  assert.deepEqual([...scope.directories].sort(), ["apps/admin", "mobile"]);
  assert.match(separateScopeNotice(scope), /apps\/admin\//);
  assert.match(separateScopeNotice(scope), /mobile\//);
});
