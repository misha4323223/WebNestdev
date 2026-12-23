import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { OrganizationAuditEntry } from "./types.js";

/** Выгрузка журнала компании: CSV, полный список без обрезки, доступ владельца и администратора. */
process.env.WEBNESTDEV_STORAGE = "json";
const root = await mkdtemp(path.join(tmpdir(), "org-audit-export-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const { auditExportFilename, renderOrganizationAuditCsv } = await import("./audit-export.js");
const { addOrgMember, appendOrgAudit, createOrganization, listOrgAudit, listOrgAuditAll } = await import("./store.js");
const { createSession, createUser } = await import("../auth/auth-store.js");
const { grantSubscription } = await import("../billing/store.js");
const Fastify = (await import("fastify")).default;
const cookie = (await import("@fastify/cookie")).default;
const { registerOrganizationRoutes } = await import("./routes.js");

const app = Fastify();
await app.register(cookie);
await registerOrganizationRoutes(app);
await app.ready();

test.after(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

function entry(overrides: Partial<OrganizationAuditEntry>): OrganizationAuditEntry {
  return {
    id: "audit-1",
    orgId: "org-1",
    at: "2026-12-23T10:00:00.000Z",
    actorId: "user-1",
    actorEmail: "owner@example.test",
    action: "organization.created",
    target: "org-1",
    details: {},
    ...overrides,
  };
}

test("CSV журнала: BOM, заголовки, подписи действий, объект и детали", () => {
  const csv = renderOrganizationAuditCsv([
    entry({
      action: "invoice.paid",
      target: "inv-1",
      details: { number: "СЧ-2026-001", amountRub: 4990, actNumber: "12", paidUntil: "2027-01-23T10:00:00.000Z" },
    }),
    entry({
      action: "project.committed",
      target: "project-1",
      details: { name: "=HYPERLINK(\"http://evil\")", message: "Обновить; каталог \"товаров\"", sha: "abcdef1234567890" },
    }),
    entry({
      action: "member.added",
      target: "user-2",
      details: { email: "new@example.test", role: "admin" },
    }),
  ], "ru");

  assert.ok(csv.startsWith("\uFEFFДата и время (UTC);Действие;Сотрудник;Объект;Детали\r\n"));
  assert.ok(csv.includes("2026-12-23T10:00:00.000Z;Оплата счёта подтверждена;owner@example.test;№ СЧ-2026-001;сумма: 4990 ₽ · акт № 12 · оплачено до 2027-01-23"));
  assert.ok(csv.includes("\"'=HYPERLINK(\"\"http://evil\"\")\""), "формула в имени проекта обезврежена и экранирована");
  assert.ok(csv.includes("\"«Обновить; каталог \"\"товаров\"\"» · abcdef1\""), "точка с запятой и кавычки в комментарии экранированы");
  assert.ok(csv.includes("Добавлен участник;owner@example.test;new@example.test;роль: администратор"));
  assert.ok(csv.endsWith("\r\n"), "файл заканчивается переводом строки");
});

test("CSV журнала на английском и безопасное имя файла", () => {
  const csv = renderOrganizationAuditCsv([
    entry({
      action: "project.pushed",
      details: { name: "Магазин", repository: "owner/shop", provider: "github", branch: "main" },
    }),
  ], "en");
  assert.ok(csv.startsWith("\uFEFFDate and time (UTC);Action;Employee;Target;Details\r\n"));
  assert.ok(csv.includes("Code pushed to repository;owner@example.test;Магазин;owner/shop (github) · branch main"));
  assert.equal(auditExportFilename("org/abc 1", new Date("2026-12-23T12:00:00.000Z")), "company-audit-orgabc1-2026-12-23.csv");
  assert.equal(auditExportFilename("///", new Date("2026-12-23T12:00:00.000Z")), "company-audit-company-2026-12-23.csv");
});

test("выгрузка получает весь журнал, а не только последние 100 записей", async () => {
  const owner = await createUser("audit-store-owner@example.test", "password-123");
  const org = await createOrganization({ name: "ООО «Полный журнал»", userId: owner.id });
  for (let index = 0; index < 105; index += 1) {
    await appendOrgAudit({
      orgId: org.id,
      actorId: owner.id,
      actorEmail: owner.email,
      action: "project.attached",
      target: "project-" + index,
      details: { name: "Проект " + index },
    });
  }
  assert.equal((await listOrgAudit(org.id, 100)).length, 100);
  const all = await listOrgAuditAll(org.id);
  assert.equal(all.length, 105);
  assert.equal(all[0].target, "project-104", "порядок — от новых к старым, как в журнале и CSV");
});

test("выгрузку получают владелец и администратор, обычный участник — нет", async () => {
  const owner = await createUser("audit-route-owner@example.test", "password-123");
  const admin = await createUser("audit-route-admin@example.test", "password-123");
  const member = await createUser("audit-route-member@example.test", "password-123");
  const stranger = await createUser("audit-route-stranger@example.test", "password-123");
  await grantSubscription({ userId: owner.id, plan: "team", days: 30 });
  await grantSubscription({ userId: admin.id, plan: "team", days: 30 });
  await grantSubscription({ userId: member.id, plan: "team", days: 30 });
  await grantSubscription({ userId: stranger.id, plan: "team", days: 30 });

  const org = await createOrganization({ name: "ООО «Выгрузка»", userId: owner.id });
  await addOrgMember({ orgId: org.id, userId: admin.id, role: "admin", addedBy: owner.id });
  await addOrgMember({ orgId: org.id, userId: member.id, role: "member", addedBy: owner.id });
  await appendOrgAudit({
    orgId: org.id,
    actorId: owner.id,
    actorEmail: owner.email,
    action: "project.created",
    target: "project-1",
    details: { name: "Отчёт отдела" },
  });

  const cookieFor = async (userId: string) => ({ cookie: "webnestdev_session=" + (await createSession(userId)).id });
  const noAuth = await app.inject({ method: "GET", url: `/api/organizations/${org.id}/audit/export` });
  assert.equal(noAuth.statusCode, 401);

  const adminResponse = await app.inject({ method: "GET", url: `/api/organizations/${org.id}/audit/export`, headers: await cookieFor(admin.id) });
  assert.equal(adminResponse.statusCode, 200, "администратор компании тоже получает выгрузку");

  const memberResponse = await app.inject({ method: "GET", url: `/api/organizations/${org.id}/audit/export`, headers: await cookieFor(member.id) });
  assert.equal(memberResponse.statusCode, 403);

  const strangerResponse = await app.inject({ method: "GET", url: `/api/organizations/${org.id}/audit/export`, headers: await cookieFor(stranger.id) });
  assert.equal(strangerResponse.statusCode, 404);

  const ownerResponse = await app.inject({ method: "GET", url: `/api/organizations/${org.id}/audit/export?locale=en`, headers: await cookieFor(owner.id) });
  assert.equal(ownerResponse.statusCode, 200);
  assert.match(ownerResponse.headers["content-type"] ?? "", /^text\/csv; charset=utf-8/);
  assert.match(String(ownerResponse.headers["content-disposition"] ?? ""), /^attachment; filename="company-audit-[a-zA-Z0-9_-]+-\d{4}-\d{2}-\d{2}\.csv"$/);
  assert.equal(ownerResponse.headers["cache-control"], "no-store");
  assert.ok(ownerResponse.body.startsWith("\uFEFFDate and time (UTC);Action;Employee;Target;Details\r\n"));
  assert.ok(ownerResponse.body.includes("Company project created;audit-route-owner@example.test;Отчёт отдела"));

  const badLocale = await app.inject({ method: "GET", url: `/api/organizations/${org.id}/audit/export?locale=de`, headers: await cookieFor(owner.id) });
  assert.equal(badLocale.statusCode, 400);
});
