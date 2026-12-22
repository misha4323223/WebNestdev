import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/** Журнал компании: коммит, отправка в репозиторий, новый релиз и откат. */
process.env.WEBNESTDEV_STORAGE = "json";
const root = await mkdtemp(path.join(tmpdir(), "org-project-audit-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const { createUser } = await import("../auth/auth-store.js");
const { createProject } = await import("../project-store.js");
const { attachOrgProject, createOrganization, listOrgAudit } = await import("./store.js");
const { logOrgProjectAction } = await import("./project-audit.js");

test.after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("действия проекта попадают в журнал компании с автором и деталями", async () => {
  const owner = await createUser("project-owner@example.test", "password-123");
  const project = await createProject("Интернет-магазин", undefined, owner.id);
  const other = await createProject("Без компании", undefined, owner.id);
  const org = await createOrganization({ name: "ООО «Журнал»", userId: owner.id });
  await attachOrgProject({ orgId: org.id, projectId: project.id, addedBy: owner.id });

  await logOrgProjectAction({ projectId: other.id, action: "project.committed", actor: { id: owner.id }, details: { message: "Без компании" } });
  assert.equal((await listOrgAudit(org.id)).length, 0, "проект без компании не пишется в журнал");

  await logOrgProjectAction({
    projectId: project.id,
    action: "project.committed",
    actor: { id: owner.id },
    details: { message: "Обновить каталог", sha: "abcdef1234567890", branch: "main" },
  });
  await logOrgProjectAction({
    projectId: project.id,
    action: "project.pushed",
    actor: { id: "editor-1", email: "editor@example.test" },
    details: { repository: "owner/shop", branch: "main", provider: "github" },
  });
  await logOrgProjectAction({ projectId: project.id, action: "project.release.started", actor: { id: owner.id }, details: { slug: "shop", releaseId: "rel_1" } });
  await logOrgProjectAction({ projectId: project.id, action: "project.release.rollback", actor: { id: owner.id }, details: { slug: "shop", releaseId: "rel_0" } });

  const audit = await listOrgAudit(org.id, 10);
  assert.equal(audit.length, 4);
  const byAction = new Map(audit.map(entry => [entry.action, entry]));
  const committed = byAction.get("project.committed");
  assert.equal(committed?.actorEmail, owner.email, "почта владельца берётся из аккаунта");
  assert.equal(committed?.details.name, "Интернет-магазин");
  assert.equal(committed?.details.message, "Обновить каталог");
  assert.equal(committed?.target, project.id);
  assert.equal(byAction.get("project.pushed")?.actorEmail, "editor@example.test");
  assert.equal(byAction.get("project.pushed")?.details.repository, "owner/shop");
  assert.equal(byAction.get("project.release.started")?.details.slug, "shop");
  assert.equal(byAction.get("project.release.rollback")?.details.releaseId, "rel_0");
});
