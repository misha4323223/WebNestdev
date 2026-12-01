import test from "node:test";
import assert from "node:assert/strict";
import { gitHostHint } from "./git-host-hint.js";

test("GitHub: атом-фид собирается из адреса сайта и API", () => {
  const fromSite = gitHostHint(new URL("https://github.com/acme/widget/commits/main"));
  assert.ok(fromSite);
  assert.match(fromSite, /https:\/\/github\.com\/acme\/widget\/commits\/<ветка>\.atom/);
  assert.match(fromSite, /vnd\.github\.v3\.diff/);

  const fromApi = gitHostHint(new URL("https://api.github.com/repos/acme/widget/commits?per_page=30"));
  assert.ok(fromApi);
  assert.match(fromApi, /https:\/\/github\.com\/acme\/widget\/commits\/<ветка>\.atom/);
});

test("подсказка говорит, что больший maxChars не поможет, и напоминает про локальную историю", () => {
  const hint = gitHostHint(new URL("https://github.com/acme/widget")) ?? "";
  assert.match(hint, /maxChars/);
  assert.match(hint, /git\.log/);
});

test("GitLab: путь репозитория не угадывается, остаётся шаблон", () => {
  const hint = gitHostHint(new URL("https://gitlab.com/acme/widget/-/commits/main"));
  assert.ok(hint);
  assert.match(hint, /format=atom/);
  assert.doesNotMatch(hint, /gitlab\.com\/acme\/widget/);
});

test("не git-хост и чужие адреса подсказку не получают", () => {
  assert.equal(gitHostHint(new URL("https://api.stripe.com/v1/charges")), undefined);
  assert.equal(gitHostHint(new URL("https://raw.githubusercontent.com/acme/widget/main/a.ts")), undefined);
});

test("запрос за атом-фидом уже компактный: подсказка не нужна", () => {
  assert.equal(gitHostHint(new URL("https://github.com/acme/widget/commits/main.atom")), undefined);
  assert.equal(gitHostHint(new URL("https://gitlab.com/acme/widget/-/commits/main?format=atom")), undefined);
});

test("флаг AGENT_GIT_HOST_HINT=0 выключает подсказку", () => {
  const url = new URL("https://github.com/acme/widget");
  assert.ok(gitHostHint(url, { AGENT_GIT_HOST_HINT: "1" }));
  assert.equal(gitHostHint(url, { AGENT_GIT_HOST_HINT: "0" }), undefined);
});
