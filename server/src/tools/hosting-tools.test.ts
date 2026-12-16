import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root = await mkdtemp(path.join(tmpdir(), "webnestdev-hosting-tools-"));
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
process.env.WEBNESTDEV_SITES_DIR = path.join(root, "sites");
process.env.WEBNESTDEV_SANDBOX_DIR = path.join(root, "sandboxes");
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_NODE_ID = "tool-test-node";
process.env.HOSTING_ENABLED = "1";
process.env.CUSTOM_DOMAINS_ENABLED = "1";
delete process.env.DATABASE_URL;

const { createUser } = await import("../auth/auth-store.js");
const { createProject } = await import("../project-store.js");
const { createPayment, markPaymentPaid } = await import("../billing/store.js");
const { createSite, beginPublish, finishPublish } = await import("../hosting/site-store.js");
const { sandboxRootPath } = await import("../sandbox/config.js");
const { getDomainByHostname } = await import("../hosting/domain-store.js");
const { checkProjectDomain, hostingSnapshot, pickDomainForCheck, publishProjectSite } = await import("../hosting/agent-actions.js");
const { selectToolNames } = await import("../agent/tool-catalog.js");
const { systemPromptFor } = await import("../agent/prompt-assembly.js");
const { HostingError } = await import("../hosting/types.js");
await import("./register.js");
const { getTool } = await import("../tool-registry.js");
const { PLATFORM_PUBLISH_RULES } = await import("../agent/platform-publish-rules.js");

after(async () => {
  await rm(root, { recursive: true, force: true });
});

let counter = 0;

async function makeUser(paid: boolean) {
  const user = await createUser("hosting-tool-" + ++counter + "@example.test", "hosting-tool-password-123");
  if (paid) {
    const payment = await createPayment({ userId: user.id, plan: "pro", amount: 990 });
    await markPaymentPaid(payment.invId);
  }
  return user;
}

async function liveSite(paid = true) {
  const user = await makeUser(paid);
  const project = await createProject("Сайт для инструмента", undefined, user.id);
  const site = await createSite({ projectId: project.id, userId: user.id, nodeId: "tool-test-node" });
  const started = await beginPublish({ siteId: site.id, userId: user.id, kind: "instant-site", nodeId: "tool-test-node" });
  await finishPublish({
    siteId: site.id,
    releaseId: started.release.id,
    userId: user.id,
    kind: "instant-site",
    bytes: 20,
    files: 1,
    sha256: "tool-test",
    manifestJson: "{}",
  });
  return { user, projectId: project.id, site };
}

function enodata() {
  return Object.assign(new Error("ENODATA"), { code: "ENODATA" });
}

test("инструменты публикации есть в реестре, а каталог выдаёт их по просьбе опубликовать или подключить домен", () => {
  for (const name of ["hosting.status", "hosting.publish", "hosting.domain.add", "hosting.domain.check"]) {
    const tool = getTool(name);
    assert.ok(tool, "нет инструмента " + name);
    assert.ok(tool.description.trim().length > 80, "у " + name + " слишком короткое описание");
  }
  const publish = selectToolNames({ mode: "developer", task: "опубликуй сайт" });
  for (const name of ["hosting.status", "hosting.publish", "hosting.domain.add", "hosting.domain.check"]) {
    assert.ok(publish.includes(name), "просьба опубликовать должна давать " + name);
  }
  assert.ok(!publish.includes("deploy.plan"), "публикация на платформе не тянет внешний деплой");

  const domain = selectToolNames({ mode: "developer", task: "подключи мой домен example.ru к сайту" });
  assert.ok(domain.includes("hosting.domain.add") && domain.includes("hosting.domain.check"));

  const edit = selectToolNames({ mode: "developer", task: "поправь кнопку" });
  assert.ok(!edit.includes("hosting.publish"), "обычная правка не даёт публикацию");

  const planner = selectToolNames({ mode: "planner", task: "опубликуй сайт" });
  assert.ok(planner.includes("hosting.status"), "планировщик видит состояние сайта");
  assert.ok(!planner.includes("hosting.publish") && !planner.includes("hosting.domain.add"), "планировщик ничего не публикует");

  const prompt = systemPromptFor(publish, "опубликуй сайт");
  assert.match(prompt, /hosting\.publish/);
  assert.match(prompt, /publication panel/);
  assert.match(PLATFORM_PUBLISH_RULES, /hosting\.publish/);
  assert.match(PLATFORM_PUBLISH_RULES, /only on the user's explicit request/);
});

test("pickDomainForCheck находит домен по id, hostname и единственной группе", () => {
  const domains = [
    { id: "d1", groupId: "g1", hostname: "example.ru", displayHostname: "example.ru" },
    { id: "d2", groupId: "g1", hostname: "www.example.ru", displayHostname: "www.example.ru" },
  ];
  assert.equal(pickDomainForCheck(domains, { hostname: "www.example.ru" }).id, "d2");
  assert.equal(pickDomainForCheck(domains, { hostname: "EXAMPLE.RU" }).id, "d1");
  assert.equal(pickDomainForCheck(domains, { domainId: "d2" }).id, "d2");
  assert.equal(pickDomainForCheck(domains, {}).id, "d1");
  const two = [...domains, { id: "d3", groupId: "g2", hostname: "other.ru", displayHostname: "other.ru" }];
  assert.throws(() => pickDomainForCheck(two, {}), (error: unknown) => error instanceof HostingError && error.code === "DOMAIN_NOT_FOUND");
  assert.throws(() => pickDomainForCheck([], {}), (error: unknown) => error instanceof HostingError && error.code === "DOMAIN_NOT_FOUND");
});

test("hosting.status показывает сайт и адрес, а чужие проекты закрыты", async () => {
  const { user, projectId } = await liveSite();
  const tool = getTool("hosting.status")!;
  const snapshot = (await tool.execute!({}, { userId: user.id, projectId } as never)) as {
    site: { slug: string; status: string; url: string } | null;
    hostingEnabled: boolean;
    releases: Array<{ status: string }>;
  };
  assert.equal(snapshot.hostingEnabled, true);
  assert.equal(snapshot.site?.status, "live");
  assert.match(snapshot.site?.url ?? "", /^https:\/\/[a-f0-9]{12}\.host\.nestdev\.ru$/);
  assert.equal(snapshot.releases[0]?.status, "ready");

  const stranger = await makeUser(false);
  const denied = (await tool.execute!({}, { userId: stranger.id, projectId } as never)) as { ok: boolean; code?: string };
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "PROJECT_NOT_FOUND");
});

test("hosting.domain.add выдаёт точные DNS-записи, hosting.domain.check подтверждает домен и делает его основным", async () => {
  const { user, projectId, site } = await liveSite();
  const add = (await getTool("hosting.domain.add")!.execute!({ hostname: "Example.RU" }, { userId: user.id, projectId } as never)) as {
    ok: boolean;
    domains: Array<{ id: string; hostname: string; isCanonical: boolean }>;
    records: Array<{ hostname: string; type: string; name: string; fullName: string; value: string; purpose: string }>;
    target: string;
    ip: string;
  };
  assert.equal(add.ok, true);
  assert.deepEqual(add.domains.map(domain => domain.hostname), ["example.ru", "www.example.ru"]);
  assert.equal(add.domains[0]?.isCanonical, true);
  const txt = add.records.filter(record => record.type === "TXT");
  assert.equal(txt.length, 2);
  assert.ok(txt.every(record => record.purpose === "verification" && record.value.startsWith("nestdev-verify=")));
  assert.equal(txt.find(record => record.hostname === "example.ru")?.name, "_nestdev-verify");
  assert.equal(txt.find(record => record.hostname === "example.ru")?.fullName, "_nestdev-verify.example.ru");
  const a = add.records.find(record => record.type === "A");
  assert.equal(a?.hostname, "example.ru");
  assert.equal(a?.name, "@");
  assert.ok(a?.value);
  const cname = add.records.find(record => record.type === "CNAME");
  assert.equal(cname?.hostname, "www.example.ru");
  assert.equal(cname?.name, "www");
  assert.equal(cname?.value, add.target + ".");

  const apex = await getDomainByHostname("example.ru");
  const www = await getDomainByHostname("www.example.ru");
  assert.ok(apex && www);
  const tokens: Record<string, string> = {
    [apex.verificationHost]: "nestdev-verify=" + apex.verificationToken,
    [www.verificationHost]: "nestdev-verify=" + www.verificationToken,
  };
  const ip = add.ip;
  const goodResolver = {
    resolveTxt: async (name: string) => {
      const value = tokens[name];
      if (!value) throw enodata();
      return [[value]];
    },
    resolve4: async (name: string) => {
      if (name === "example.ru") return [ip];
      throw enodata();
    },
    resolveCname: async (name: string) => {
      if (name === "www.example.ru") return [add.target];
      throw enodata();
    },
    resolveCaa: async () => [],
  };
  const checked = await checkProjectDomain({
    projectId,
    userId: user.id,
    hostname: "example.ru",
    resolver: goodResolver,
    scheduleActivation: false,
  });
  assert.equal(checked.ok, true);
  assert.equal(checked.canonical, true);
  assert.equal(checked.checks.length, 2);
  assert.ok(checked.checks.every(check => check.txt.allowed && check.traffic.allowed && check.caa.allowed));
  assert.ok(checked.domains.every(domain => domain.status === "configuring" || domain.status === "issuing_certificate" || domain.status === "active"));

  // Без записей проверка не проходит и объясняет причину по каждому имени.
  const badResolver = {
    resolveTxt: async () => { throw enodata(); },
    resolve4: async () => { throw enodata(); },
    resolveCname: async () => { throw enodata(); },
    resolveCaa: async () => [],
  };
  const failed = await checkProjectDomain({
    projectId,
    userId: user.id,
    hostname: "example.ru",
    resolver: badResolver,
    scheduleActivation: false,
  });
  assert.equal(failed.ok, false);
  assert.ok(failed.checks.every(check => !check.txt.allowed && !check.traffic.allowed));
  assert.match((failed as { hint?: string }).hint ?? "", /hosting\.domain\.check/);

  // Снимок состояния показывает подключённые домены.
  const snapshot = (await hostingSnapshot({ projectId, userId: user.id })) as { customDomains: { connected: Array<{ hostname: string }> } };
  assert.deepEqual(snapshot.customDomains.connected.map(domain => domain.hostname).sort(), ["example.ru", "www.example.ru"]);
  assert.equal(site.id.length > 0, true);
});

test("свой домен не подключается без публикации и на бесплатном тарифе", async () => {
  const tool = getTool("hosting.domain.add")!;
  const user = await makeUser(false);
  const project = await createProject("Черновик сайта", undefined, user.id);
  await createSite({ projectId: project.id, userId: user.id, nodeId: "tool-test-node" });
  const notLive = (await tool.execute!({ hostname: "draft-example.ru" }, { userId: user.id, projectId: project.id } as never)) as {
    ok: boolean;
    code?: string;
    hint?: string;
  };
  assert.equal(notLive.ok, false);
  assert.equal(notLive.code, "DOMAIN_NOT_READY");
  assert.match(notLive.hint ?? "", /hosting\.publish/);

  const free = await liveSite(false);
  const planLocked = (await tool.execute!({ hostname: "free-example.ru" }, { userId: free.user.id, projectId: free.projectId } as never)) as {
    ok: boolean;
    code?: string;
    hint?: string;
  };
  assert.equal(planLocked.ok, false);
  assert.equal(planLocked.code, "DOMAIN_PLAN_REQUIRED");
  assert.match(planLocked.hint ?? "", /Плюс/);
});

test("hosting.publish публикует готовую статику, принимает имя сайта и возвращает адрес", async () => {
  const user = await makeUser(false);
  const project = await createProject("Кофейня", undefined, user.id);
  const dir = sandboxRootPath(project.id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "index.html"), "<!doctype html><html><body><h1>Кофейня</h1></body></html>", "utf8");

  const result = await publishProjectSite({
    projectId: project.id,
    userId: user.id,
    slug: "Kofeynya",
    waitMs: 20_000,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.live, true);
  assert.equal(result.slug, "kofeynya");
  assert.equal(result.url, "https://kofeynya.host.nestdev.ru");

  // Повторная публикация с тем же именем не создаёт второй сайт, а выкатывает новый релиз.
  const republished = await publishProjectSite({ projectId: project.id, userId: user.id, slug: "kofeynya", waitMs: 20_000 });
  assert.equal(republished.ok, true, JSON.stringify(republished));
  assert.notEqual(republished.release.id, result.release.id);

  // Занятое имя объясняется подсказкой, а не сырой ошибкой.
  const other = await makeUser(false);
  const otherProject = await createProject("Другой сайт", undefined, other.id);
  const otherDir = sandboxRootPath(otherProject.id);
  await mkdir(otherDir, { recursive: true });
  await writeFile(path.join(otherDir, "index.html"), "<html><body>ok</body></html>", "utf8");
  const tool = getTool("hosting.publish")!;
  const taken = (await tool.execute!(
    { slug: "kofeynya", waitSeconds: 0 },
    { userId: other.id, projectId: otherProject.id } as never,
  )) as { ok: boolean; code?: string; hint?: string };
  assert.equal(taken.ok, false);
  assert.equal(taken.code, "SLUG_TAKEN");
  assert.match(taken.hint ?? "", /другое имя/);
});
