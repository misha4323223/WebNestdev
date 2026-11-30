import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RepoSummary } from "./types.js";

/**
 * Контрактные проверки всех хостингов кода.
 *
 * Юнит-тесты отдельных провайдеров проверяют разбор ответа, но не замечают, что запрос просит
 * параметр, которого API не знает: GitVerse отвечал 400 VALIDATION_ERROR на `sort` и
 * `per_page=100`, и узнать об этом можно было только от пользователя. Здесь каждый провайдер
 * обязан собрать ровно тот запрос, который описан в его документации, а ответ — привести к
 * общему `RepoSummary`, на котором держатся карточка и импорт.
 *
 * Сеть не нужна: `fetch` подменяется, подключения GitHub/GitLab пишутся во временный каталог.
 */

const dataDir = await mkdtemp(path.join(os.tmpdir(), "repo-providers-"));
process.env.WEBNESTDEV_DATA_DIR = dataDir;
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_ENCRYPTION_KEY = "11".repeat(32);
process.env.GITHUB_API_BASE = "https://api.github.test";
process.env.GITLAB_BASE_URL = "https://gitlab.test";

const { gitverse } = await import("./gitverse.js");
const { sourcecraft } = await import("./sourcecraft.js");
const { REPO_PROVIDERS } = await import("./index.js");
const { saveGitHubConnection, deleteGitHubConnection } = await import("../github/github-connection-store.js");
const { listGitHubRepositories, getGitHubLoginFromToken } = await import("../github/github-api.js");
const { saveGitLabConnection, deleteGitLabConnection } = await import("../gitlab/gitlab-connection-store.js");
const { listGitLabRepositories, getGitLabTree, getGitLabLoginFromToken } = await import("../gitlab/gitlab-api.js");

after(async () => { await rm(dataDir, { recursive: true, force: true }); });

const realFetch = globalThis.fetch;
type Call = { url: string; headers: Headers };
let calls: Call[] = [];

function reply(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

function stubFetch(handler: (call: Call, index: number) => Response) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), headers: new Headers(init?.headers) };
    calls.push(call);
    return handler(call, calls.length - 1);
  }) as typeof fetch;
}

function restoreFetch() { globalThis.fetch = realFetch; }

/** Параметры, которых нет в документации провайдера: именно они превращаются в 400 у пользователя. */
const UNDOCUMENTED_QUERY: Record<string, string[]> = {
  gitverse: ["sort", "direction", "order", "affiliation", "visibility", "type"],
  sourcecraft: ["sort", "direction", "order", "per_page", "page"],
};

const GITVERSE_REPO = {
  id: 7, name: "site", full_name: "team/site", default_branch: "main",
  html_url: "https://gitverse.ru/team/site", clone_url: "https://gitverse.ru/team/site.git",
  owner: { login: "team" }, private: true,
};

const SOURCECRAFT_REPO = {
  id: "repo-1", slug: "app", default_branch: "main",
  organization: { slug: "team" }, clone_url: { https: "https://git.sourcecraft.dev/team/app.git" },
  visibility: "private",
};

test("GitVerse: список репозиториев просит только page и per_page не больше 50", async () => {
  stubFetch(() => reply([GITVERSE_REPO]));
  try {
    await gitverse.listRepositories("token");
  } finally { restoreFetch(); }
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).pathname + new URL(calls[0].url).search, "/user/repos?page=1&per_page=50");
  const perPage = Number(new URL(calls[0].url).searchParams.get("per_page"));
  assert.ok(perPage <= 50, "GitVerse отклоняет per_page больше 50");
  for (const name of UNDOCUMENTED_QUERY.gitverse) {
    assert.equal(new URL(calls[0].url).searchParams.has(name), false, "лишний параметр " + name);
  }
});

test("GitVerse: полные страницы читаются не больше пяти раз", async () => {
  const fullPage = Array.from({ length: 50 }, (_, index) => ({ name: "repo-" + index, full_name: "team/repo-" + index }));
  stubFetch(() => reply(fullPage));
  let repositories: RepoSummary[];
  try {
    repositories = await gitverse.listRepositories("token");
  } finally { restoreFetch(); }
  assert.equal(calls.length, 5, "без предела список бесконечно листал бы полные страницы");
  assert.equal(repositories.length, 250);
  assert.match(calls[4].url, /page=5&per_page=50$/);
});

test("GitVerse: 400 показывает, какой запрос отклонён", async () => {
  stubFetch(() => reply({ code: "VALIDATION_ERROR", message: "Invalid request" }, 400));
  try {
    await assert.rejects(() => gitverse.listRepositories("token"), (error: Error) => {
      assert.match(error.message, /400/);
      assert.match(error.message, /\/user\/repos/);
      return true;
    });
  } finally { restoreFetch(); }
});

test("GitVerse: getRepository кодирует владельца и имя репозитория", async () => {
  stubFetch(() => reply({ ...GITVERSE_REPO, full_name: "team/my repo" }));
  try {
    await gitverse.getRepository("token", "team/my repo");
  } finally { restoreFetch(); }
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).pathname, "/repos/team/my%20repo");
  assert.equal(calls[0].url.includes(" "), false);
});

test("SourceCraft: список идёт в /me/repos одним документированным запросом", async () => {
  stubFetch(() => reply({ repositories: [SOURCECRAFT_REPO] }));
  let repositories: RepoSummary[];
  try {
    repositories = await sourcecraft.listRepositories("pat");
  } finally { restoreFetch(); }
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.pathname + url.search, "/me/repos?page_size=100");
  assert.equal(calls[0].headers.get("Authorization"), "Bearer pat");
  for (const name of UNDOCUMENTED_QUERY.sourcecraft) {
    assert.equal(url.searchParams.has(name), false, "лишний параметр " + name);
  }
  assert.equal(repositories.length, 1);
});

test("Все провайдеры из REPO_PROVIDERS отдают одинаковый RepoSummary", async () => {
  const bodies: Record<string, unknown> = {
    gitverse: [GITVERSE_REPO],
    sourcecraft: { repositories: [SOURCECRAFT_REPO] },
  };
  for (const provider of REPO_PROVIDERS) {
    stubFetch(() => reply(bodies[provider.id]));
    let repositories: RepoSummary[];
    try {
      repositories = await provider.listRepositories("token");
    } finally { restoreFetch(); }
    assert.equal(repositories.length, 1, provider.id + ": репозиторий потерялся при разборе");
    const repository = repositories[0];
    for (const field of ["id", "owner", "name", "fullName", "defaultBranch", "url", "cloneUrl"] as const) {
      assert.ok(repository[field], provider.id + ": пустое поле " + field);
    }
    assert.match(repository.url, /^https:\/\//, provider.id + ": ссылка не https");
    assert.match(repository.cloneUrl, /^https:\/\//, provider.id + ": адрес клона не https");
    assert.ok(!repository.fullName.startsWith("/"), provider.id + ": fullName без владельца");
  }
});

test("Все провайдеры одинаково собирают ссылку на коммит", async () => {
  for (const provider of REPO_PROVIDERS) {
    assert.match(provider.apiBase, /^https:\/\/[^/]+$/, provider.id + ": apiBase с завершающим слэшем");
    assert.match(provider.tokenUrl, /^https:\/\//, provider.id + ": tokenUrl не https");
    assert.ok(provider.gitUsername, provider.id + ": пустое имя для git-аутентификации");
    const repository: RepoSummary = {
      id: "team/site", owner: "team", name: "site", fullName: "team/site",
      defaultBranch: "main", url: "https://example.test/team/site/", cloneUrl: "https://example.test/team/site.git",
    };
    assert.equal(provider.commitUrl(repository, "abc123"), "https://example.test/team/site/commit/abc123");
  }
});

test("GitHub: список идёт в /user/repos с сортировкой по обновлению", async () => {
  await saveGitHubConnection("contract-github", "tok-github", "pimashin");
  stubFetch(() => reply([{ id: 1, name: "site", full_name: "team/site", owner: { login: "team" }, private: false }]));
  try {
    await listGitHubRepositories("contract-github");
  } finally { restoreFetch(); await deleteGitHubConnection("contract-github"); }
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin, "https://api.github.test");
  assert.equal(url.pathname + url.search, "/user/repos?sort=updated&per_page=100");
  assert.equal(calls[0].headers.get("Authorization"), "Bearer tok-github");
  assert.match(calls[0].headers.get("Accept") ?? "", /github/);
});

test("GitHub: 401 при проверке токена объясняет причину", async () => {
  stubFetch(() => reply({ message: "Bad credentials" }, 401));
  try {
    await assert.rejects(() => getGitHubLoginFromToken("bad"), /не принял токен/);
  } finally { restoreFetch(); }
});

test("GitLab: список проектов просит только участие и last_activity_at", async () => {
  await saveGitLabConnection("contract-gitlab", "tok-gitlab", "pimashin", "https://gitlab.test");
  stubFetch(() => reply([{ id: 1, name: "app", path: "app", path_with_namespace: "team/app", default_branch: "main", web_url: "https://gitlab.test/team/app" }]));
  try {
    await listGitLabRepositories("contract-gitlab");
  } finally { restoreFetch(); await deleteGitLabConnection("contract-gitlab"); }
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.pathname + url.search, "/api/v4/projects?membership=true&simple=true&per_page=100&order_by=last_activity_at");
  assert.equal(calls[0].headers.get("Authorization"), "Bearer tok-gitlab");
});

test("GitLab: дерево читается страницами по x-next-page", async () => {
  await saveGitLabConnection("contract-gitlab-tree", "tok-gitlab", "pimashin", "https://gitlab.test");
  stubFetch((_call, index) => index === 0
    ? reply([{ id: "1", name: "a.ts", type: "blob", path: "src/a.ts", mode: "100644" }], 200, { "x-next-page": "2" })
    : reply([{ id: "2", name: "b.ts", type: "blob", path: "src/b.ts", mode: "100644" }], 200, { "x-next-page": "" }));
  let entries: Array<{ path: string }> = [];
  try {
    entries = await getGitLabTree("contract-gitlab-tree", 1, "feature/x");
  } finally { restoreFetch(); await deleteGitLabConnection("contract-gitlab-tree"); }
  assert.equal(calls.length, 2, "пустой x-next-page должен остановить обход");
  assert.deepEqual(entries.map(entry => entry.path), ["src/a.ts", "src/b.ts"]);
  for (const call of calls) {
    assert.match(new URL(call.url).search, /ref=feature%2Fx/, "ветка должна быть закодирована");
  }
});

test("GitLab: без подключения ошибка понятна и в сеть не уходит", async () => {
  stubFetch(() => reply({ message: "401 Unauthorized" }, 401));
  try {
    await assert.rejects(() => listGitLabRepositories("nobody-connected"), /не подключён/);
    await assert.rejects(() => getGitLabLoginFromToken("bad"), /не принял токен/);
  } finally { restoreFetch(); }
  assert.equal(calls.length, 1, "список без подключения не должен делать запрос");
});
