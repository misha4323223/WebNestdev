import test from "node:test";
import assert from "node:assert/strict";

/**
 * Хранилище в режиме PostgreSQL без инициализированного пула: любой запрос к связи
 * проекта с компанией падает. Проверяем, что при сбое доступ закрывается, а проект
 * компании не превращается в «личный» (иначе исключённый создатель снова стал бы владельцем).
 */
process.env.WEBNESTDEV_STORAGE = "postgres";
process.env.DATABASE_URL = "postgres://unused:unused@127.0.0.1:1/unused";

const { organizationProjectMode, roleForProject } = await import("./access-core.js");

test("сбой поиска компании закрывает доступ, а не выдаёт права владельца", async () => {
  const project = { id: "p-company", userId: "u-creator" };
  assert.equal(await roleForProject(project, "u-creator"), null);
  assert.equal(await organizationProjectMode(project.id), "billing_only");
});
