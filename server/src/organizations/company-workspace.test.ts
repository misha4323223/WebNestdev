import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Рабочее пространство компании: проект принадлежит компании, доступ даёт членство
 * в ней, а кредиты, лимиты и хранилище считаются на subject `org:<id>`.
 */
process.env.WEBNESTDEV_STORAGE = "json";
const root = await mkdtemp(path.join(tmpdir(), "org-company-workspace-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const { createUser } = await import("../auth/auth-store.js");
const { createProject, deleteProject, listProjects } = await import("../project-store.js");
const {
  addOrgMember,
  attachOrgProject,
  createOrganization,
  detachOrgProject,
  getOrganizationProject,
  listOrgAudit,
  removeOrgMember,
  updateOrganizationBilling,
} = await import("./store.js");
const { saveCompanyBillingSettings } = await import("./billing-settings.js");
const { orgSubjectId } = await import("./subject.js");
const { planForSubject } = await import("../account/subject-plan.js");
const { roleForProject } = await import("../collaboration/access-core.js");
const { listAccessibleProjects } = await import("../collaboration/access.js");
const {
  grantOrganizationCredits,
  organizationCreditUsageSummary,
  recordOrganizationCreditUsage,
} = await import("./credits.js");
const { getCreditBudget } = await import("../account/usage-store.js");
const { BillingError, companyBillingView, grantCompanyCredits } = await import("./billing.js");
const { forgetProjectStorage, getStorageOverview, refreshProjectSize, transferProjectStorage } = await import(
  "../account/storage-quota.js"
);

test.after(async () => {
  await rm(root, { recursive: true, force: true });
});

const owner = await createUser("ws-owner@example.test", "password-123");
const admin = await createUser("ws-admin@example.test", "password-123");
const member = await createUser("ws-member@example.test", "password-123");
const stranger = await createUser("ws-stranger@example.test", "password-123");
const org = await createOrganization({ name: "ООО «Цех»", userId: owner.id });
await addOrgMember({ orgId: org.id, userId: admin.id, role: "admin", addedBy: owner.id });
await addOrgMember({ orgId: org.id, userId: member.id, role: "member", addedBy: owner.id });

test("доступ к проекту компании даёт только членство в компании", async () => {
  const shared = await createProject("Общий сайт", undefined, owner.id);
  const personal = await createProject("Личный", undefined, owner.id);
  await attachOrgProject({ orgId: org.id, projectId: shared.id, addedBy: owner.id });

  assert.equal(await roleForProject(shared, owner.id), "owner");
  assert.equal(await roleForProject(shared, admin.id), "owner");
  assert.equal(await roleForProject(shared, member.id), "editor");
  assert.equal(await roleForProject(shared, stranger.id), null);
  assert.equal(await roleForProject(personal, owner.id), "owner");

  const personalList = await listProjects(owner.id);
  assert.ok(personalList.some(project => project.id === personal.id));
  assert.ok(!personalList.some(project => project.id === shared.id), "проект компании не в личном списке");

  const accessible = await listAccessibleProjects(member.id);
  const visible = accessible.find(project => project.id === shared.id);
  assert.equal(visible?.accessRole, "editor");
  assert.equal(visible?.organizationId, org.id);
  assert.equal(visible?.organizationName, org.name);

  // Исключённый из компании создатель теряет доступ к своему проекту компании.
  const memberProject = await createProject("Проект участника", undefined, member.id);
  await attachOrgProject({ orgId: org.id, projectId: memberProject.id, addedBy: member.id });
  assert.equal(await roleForProject(memberProject, member.id), "editor");
  await removeOrgMember(org.id, member.id);
  assert.equal(await roleForProject(memberProject, member.id), null);
  await addOrgMember({ orgId: org.id, userId: member.id, role: "member", addedBy: owner.id });

  await detachOrgProject(org.id, shared.id);
  assert.equal(await getOrganizationProject(shared.id), null);
  assert.ok((await listProjects(owner.id)).some(project => project.id === shared.id), "отвязка возвращает проект в личный аккаунт");
  await deleteProject(memberProject.id, member.id);
  assert.equal(await getOrganizationProject(memberProject.id), null, "удаление проекта убирает связь с компанией");
});

test("кредиты и лимиты компании считаются по уровню тарифа и subject компании", async () => {
  const subject = orgSubjectId(org.id);
  assert.equal(await planForSubject(subject), "pro", "пилот идёт на уровне «Плюс»");

  // Текущая дата: companyBillingView считает расход за текущий месяц, фиксированная дата ломала тест с 1-го числа.
  const now = new Date();
  const project = await createProject("Кредитный проект", undefined, owner.id);
  await attachOrgProject({ orgId: org.id, projectId: project.id, addedBy: owner.id });
  await recordOrganizationCreditUsage(org.id, { runId: "run-1", projectId: project.id, actorId: owner.id, kind: "agent", credits: 40 }, now);
  await recordOrganizationCreditUsage(org.id, { runId: "run-1", projectId: project.id, actorId: owner.id, kind: "agent", credits: 40 }, now);
  await recordOrganizationCreditUsage(org.id, { runId: "run-2", projectId: project.id, actorId: admin.id, kind: "image", credits: 20 }, now);

  const summary = await organizationCreditUsageSummary(org.id, now);
  assert.equal(summary.used, 60, "повтор с тем же run_id не удваивает расход");
  assert.equal(summary.byActor.get(owner.id), 40);
  assert.equal(summary.byActor.get(admin.id), 20);
  assert.equal(summary.byProject.get(project.id), 60);

  const granted = await grantOrganizationCredits(org.id, 500, "тест");
  assert.equal(granted.balance, 500);
  const budget = await getCreditBudget(subject, "pro", now);
  assert.equal(budget.planLimit, 4000);
  assert.equal(budget.purchased, 500);
  assert.equal(budget.limit, 4500);

  const extra = await grantCompanyCredits(org.id, 250, "бонус", { id: owner.id, email: owner.email });
  assert.equal(extra.balance, 750);
  const audit = await listOrgAudit(org.id, 20);
  assert.ok(audit.some(entry => entry.action === "credits.granted" && entry.details.credits === 250));
  await assert.rejects(
    () => grantCompanyCredits(org.id, 0, "", { id: owner.id, email: owner.email }),
    (error: unknown) => error instanceof BillingError && error.code === "BAD_CREDITS",
  );

  const view = await companyBillingView(org);
  assert.equal(view.level, "pro");
  assert.equal(view.seats, 5);
  assert.equal(view.projectsLimit, 3);
  assert.equal(view.credits.perMonth, 4000);
  assert.equal(view.credits.purchased, 750);
  assert.equal(view.credits.byMember.find(item => item.userId === owner.id)?.credits, 40);
  assert.equal(view.included.databaseBytes > 0, true);
  assert.equal(view.included.functionsPerSite > 0, true);
});

test("тариф компании уровня enterprise снимает лимит мест и открывает возможности", async () => {
  await saveCompanyBillingSettings({
    plans: [
      { id: "plus", name: "Плюс", description: "", monthlyPriceRub: 0, yearlyPriceRub: 0, seats: 5, projects: 6, level: "pro", creditsPerMonth: 8_000, active: true },
      { id: "premium", name: "Премиум", description: "", monthlyPriceRub: 0, yearlyPriceRub: 0, seats: 5, projects: 9, level: "team", creditsPerMonth: 16_000, active: true },
      { id: "corp", name: "Бизнес", description: "", monthlyPriceRub: 0, yearlyPriceRub: 0, seats: 50, projects: 6, level: "enterprise", creditsPerMonth: 32_000, active: true },
    ],
  });
  const move = (billingPlanId: string) => updateOrganizationBilling(org.id, {
    billingPlanId, billingPeriod: "month", billingSeats: org.billingSeats, paidUntil: org.paidUntil,
  });
  try {
    const corp = await move("corp");
    assert.ok(corp);
    const view = await companyBillingView(corp);
    assert.equal(view.level, "enterprise");
    assert.equal(view.seats, 0, "0 в API значит «без ограничения мест»");
    assert.equal(view.credits.perMonth, 32_000);
    assert.equal(view.included.storageBytes, 53_687_091_200);
    assert.equal(view.included.sso, true);
    assert.equal(view.included.auditLog, true);
    assert.equal(view.included.prioritySupport, true);

    const premium = await move("premium");
    assert.ok(premium);
    const teamView = await companyBillingView(premium);
    assert.equal(teamView.level, "team");
    assert.equal(teamView.seats, 5, "у «Премиума» компания до 5 мест");
    assert.equal(teamView.credits.perMonth, 16_000);
    assert.equal(teamView.included.sso, false);
    assert.equal(teamView.included.auditLog, false);
    assert.equal(teamView.included.prioritySupport, false);
  } finally {
    await updateOrganizationBilling(org.id, {
      billingPlanId: "pilot", billingPeriod: "pilot", billingSeats: 5, paidUntil: org.paidUntil,
    });
  }
});

test("хранилище проекта компании переезжает между создателем и компанией", async () => {
  const subject = orgSubjectId(org.id);
  const project = await createProject("Хранилище компании", undefined, owner.id);
  await attachOrgProject({ orgId: org.id, projectId: project.id, addedBy: owner.id });

  await refreshProjectSize(project.id, owner.id);
  const orgOverview = await getStorageOverview(subject, "pro");
  assert.ok(orgOverview.projects.some(item => item.id === project.id), "размер проекта компании пишется в её квоту");
  const personalOverview = await getStorageOverview(owner.id, "pro");
  assert.ok(!personalOverview.projects.some(item => item.id === project.id), "личная квота проекта компании не считает");

  await detachOrgProject(org.id, project.id);
  await transferProjectStorage([project.id], subject, owner.id);
  const afterDetach = await getStorageOverview(owner.id, "pro");
  assert.ok(afterDetach.projects.some(item => item.id === project.id), "отвязка возвращает размер в личную квоту");
  assert.ok(!(await getStorageOverview(subject, "pro")).projects.some(item => item.id === project.id));

  await forgetProjectStorage(project.id, owner.id);
  const afterForget = (await getStorageOverview(owner.id, "pro")).projects.find(item => item.id === project.id);
  assert.equal(afterForget?.measuredAt, null, "очистка размера убирает запись проекта из квоты");
});
