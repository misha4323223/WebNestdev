import test from "node:test";
import assert from "node:assert/strict";
import { explicitPushRequest, filterSecretStatus, gitBinaryMissing, parseNumstat, redactSecretEnvDiff, secretPathspecExclusions } from "./git-tools.js";
import { affirmativeReply, clearRecentQuestionAnswers, consumeQuestionPush, recordQuestionAnswer } from "./push-confirmation.js";
import { getTool } from "../tool-registry.js";

test("diff секретного файла выбрасывается целиком, а обычный остаётся", () => {
  const output = [
    "diff --git a/src/app.ts b/src/app.ts",
    "index 1..2 100644",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "diff --git a/.env.local b/.env.local",
    "index 3..4 100644",
    "--- a/.env.local",
    "+++ b/.env.local",
    "@@ -1 +1 @@",
    "-STRIPE=sk_live_old",
    "+STRIPE=sk_live_new",
    "diff --git a/apps/web/.env.production b/apps/web/.env.production",
    "--- a/apps/web/.env.production",
    "+++ b/apps/web/.env.production",
    "+TOKEN=secret",
    "",
  ].join("\n");
  const redacted = redactSecretEnvDiff(output);
  assert.match(redacted, /src\/app\.ts/);
  assert.match(redacted, /\+new/);
  assert.doesNotMatch(redacted, /STRIPE|TOKEN|\.env/);
});

test("git diff --numstat: счётчики, бинарные файлы и секретные пути", () => {
  const files = parseNumstat([
    "12\t3\tsrc/app.ts",
    "-\t-\tpublic/logo.png",
    "1\t1\t.env.local",
    "0\t0\tapps/web/.env.production",
    "",
  ].join("\n"));
  assert.deepEqual(files, [
    { path: "src/app.ts", additions: 12, deletions: 3, binary: false },
    { path: "public/logo.png", additions: null, deletions: null, binary: true },
  ]);
});

test("git add исключает секретные файлы по literal pathspec, не трогая шаблон", () => {
  const paths = secretPathspecExclusions([".env.local", "apps/web/.env.production"]);
  assert.deepEqual(paths, [
    ":(exclude,literal).env.local",
    ":(exclude,literal)apps/web/.env.production",
  ]);
  assert.ok(!paths.some((value) => value.includes(".env.example")));
});

test("статус не показывает секретные пути, включая переименование в секрет", () => {
  const output = [
    "## main",
    " M src/app.ts",
    "?? .env.local",
    "A  apps/web/.env",
    "R  config.ts -> .env.production",
    "?? .env.example",
  ].join("\n");
  const filtered = filterSecretStatus(output);
  assert.match(filtered, /## main/);
  assert.match(filtered, /src\/app\.ts/);
  assert.match(filtered, /\.env\.example/);
  assert.doesNotMatch(filtered, /\.env\.local|apps\/web\/\.env|\.env\.production/);
});

test("отправка в репозиторий начинается только по явной просьбе человека", () => {
  for (const text of [
    "запушь изменения",
    "отправь на GitHub",
    "выложи в репозиторий",
    "сделай push",
    "залей на гитхаб",
    "обнови репозиторий",
  ]) {
    assert.equal(explicitPushRequest(text), true, text);
  }
  // Завершение задачи и обычные слова про git — не просьба отправить коммиты.
  for (const text of [
    "сделай лендинг",
    "покажи git status",
    "закоммить изменения",
    "пушка на главной не работает",
    "отправь форму на почту",
    "",
  ]) {
    assert.equal(explicitPushRequest(text), false, text);
  }
});

test("git.push без просьбы человека не отправляет, а просит спросить", async () => {
  const tool = getTool("git.push");
  assert.ok(tool?.execute);
  await assert.rejects(
    tool.execute({}, {
      projectId: "p1",
      userId: "u1",
      runId: "r1",
      request: { projectId: "p1", userId: "u1", messages: [{ role: "user", content: "сделай лендинг" }] },
    }),
    /не просил отправлять/,
  );
});

test("git.push с просьбой без панели подтверждения не отправляет (fail closed)", async () => {
  const tool = getTool("git.push");
  assert.ok(tool?.execute);
  const result = await tool.execute({}, {
    projectId: "p1",
    userId: "u1",
    runId: "r1",
    request: { projectId: "p1", userId: "u1", messages: [{ role: "user", content: "запушь изменения" }] },
  }) as { pushed?: boolean };
  assert.equal(result.pushed, false);
});

test("короткое «да» и кнопка в вопросе про отправку дают согласие, отрицание и чужая тема — нет", async () => {
  clearRecentQuestionAnswers();
  const tool = getTool("git.push");
  assert.ok(tool?.execute);
  for (const text of ["да", "Да, отправляй", "отправь", "ок"]) {
    assert.equal(affirmativeReply(text), true, text);
  }
  for (const text of ["нет", "не отправляй", "да нет", "давай сделаем лендинг", "отправь форму на почту"]) {
    assert.equal(affirmativeReply(text), false, text);
  }

  // «да» в чате проходит словесный замок и доходит до карточки подтверждения (без панели — fail closed).
  const afterYes = await tool.execute({}, {
    projectId: "p1",
    userId: "u1",
    runId: "r1",
    request: { projectId: "p1", userId: "u1", messages: [{ role: "user", content: "да" }] },
  }) as { pushed?: boolean };
  assert.equal(afterYes.pushed, false);

  // Ответ кнопкой «Да» на вопрос агента тоже считается согласием, даже если в репликах его нет.
  recordQuestionAnswer({ projectId: "p2", userId: "u2", question: "Отправить изменения на GitHub?", answer: "Да" });
  assert.equal(consumeQuestionPush("p2", "u2"), true);
  assert.equal(consumeQuestionPush("p2", "u2"), false, "согласие забирается один раз");
  recordQuestionAnswer({ projectId: "p2", userId: "u2", question: "Отправить изменения на GitHub?", answer: "Нет" });
  assert.equal(consumeQuestionPush("p2", "u2"), false);
  recordQuestionAnswer({ projectId: "p2", userId: "u2", question: "Какой цвет кнопки?", answer: "Синий" });
  assert.equal(consumeQuestionPush("p2", "u2"), false, "вопрос не про отправку");

  const viaButton = await tool.execute({}, {
    projectId: "p3",
    userId: "u3",
    runId: "r1",
    request: { projectId: "p3", userId: "u3", messages: [{ role: "user", content: "сделай лендинг" }] },
  }).catch((error: Error) => error);
  assert.ok(viaButton instanceof Error, "без согласия по-прежнему отказ");
  clearRecentQuestionAnswers();
});

test("ответ оболочки «git: not found» распознаётся как отсутствие git в образе", () => {
  // Ровно то, что вернул контейнер песочницы: код 127 и сообщение оболочки вместо состояния репозитория.
  assert.equal(
    gitBinaryMissing({ ok: false, exitCode: 127, stderr: "/bin/sh: 1: git: not found\n" }),
    true,
  );
  assert.equal(
    gitBinaryMissing({ ok: false, exitCode: 1, stderr: "fatal: not a git repository (or any of the parent directories): .git" }),
    false,
  );
  assert.equal(gitBinaryMissing({ ok: true, exitCode: 0, stderr: "" }), false);
});
