/**
 * Smoke-тест хранилища PostgreSQL.
 *
 * Зачем: 76 тестовых файлов работают на JSON-ветке, поэтому SQL-запросы и миграции схемы в CI
 * не выполняются. Этот сценарий запускает настоящий PostgreSQL: инициализацию схемы, сверку с
 * кодом, пользователя, проект, лимит частоты и очередь заданий. Ошибка здесь — это ошибка,
 * которую иначе увидел бы пользователь в проде.
 *
 * Без `WEBNESTDEV_STORAGE=postgres` и `DATABASE_URL` сценарий не запускается: случайный
 * прогон на JSON ничего бы не проверил и создал бы ложное «зелёно».
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

if (process.env.WEBNESTDEV_STORAGE !== "postgres" || !process.env.DATABASE_URL) {
  console.error("[pg-smoke] нужен PostgreSQL: WEBNESTDEV_STORAGE=postgres и DATABASE_URL");
  process.exit(1);
}
process.env.NODE_ENV ??= "test";

const { initializeStorage, closeStorage, verifyStorageSchema } = await import("../storage/ydb.js");
const { createUser, findUserByEmail } = await import("../auth/auth-store.js");
const { createProject, getProject, listProjects } = await import("../project-store.js");
const {
  consumeRateLimit,
  clearRateLimits,
  activeRateLimitWindows,
} = await import("../storage/rate-limit-store.js");
const { enqueueJob, claimJob, finishJob, jobById } = await import("../jobs/store.js");

const checks: string[] = [];
function pass(line: string) {
  checks.push(line);
  console.log("PASS " + line);
}

try {
  // 1. Схема: миграции под advisory-локом и сверка таблиц/колонок с кодом.
  await initializeStorage();
  await verifyStorageSchema();
  pass("схема: миграции и критичные таблицы совпадают с кодом");

  // 2. Пользователь: INSERT с уникальным email и SELECT по нему.
  const email = "pg-smoke-" + randomUUID() + "@example.test";
  const user = await createUser(email, "correct-horse-battery", { emailVerified: true });
  const found = await findUserByEmail(email);
  assert.equal(found?.id, user.id);
  pass("users: INSERT + SELECT по email");

  // 3. Проект: INSERT, SELECT и список. Здесь же проверяется ensureLocalNode.
  const project = await createProject("PG smoke", undefined, user.id);
  assert.equal((await getProject(project.id))?.userId, user.id);
  assert.ok((await listProjects(user.id)).some(item => item.id === project.id));
  pass("projects: INSERT + SELECT + список");

  // 4. Лимит частоты: атомарный ON CONFLICT, счётчик и удаление окон.
  const now = Date.now();
  await clearRateLimits();
  const key = "smoke:login:" + randomUUID();
  const first = await consumeRateLimit(key, 2, 60_000, now);
  const second = await consumeRateLimit(key, 2, 60_000, now);
  const third = await consumeRateLimit(key, 2, 60_000, now);
  assert.deepEqual([first.allowed, second.allowed, third.allowed], [true, true, false]);
  assert.equal(await activeRateLimitWindows(now), 1);
  await clearRateLimits();
  assert.equal(await activeRateLimitWindows(now), 0);
  pass("rate_limits: ON CONFLICT, счётчик, COUNT и DELETE");

  // 5. Очередь: дедупликация активного задания и захват с FOR UPDATE SKIP LOCKED.
  const subject = "smoke-" + randomUUID();
  const queued = await enqueueJob({
    kind: "project.archive",
    projectId: project.id,
    userId: user.id,
    subject,
  });
  const duplicate = await enqueueJob({
    kind: "project.archive",
    projectId: project.id,
    userId: user.id,
    subject,
  });
  assert.equal(duplicate.id, queued.id);
  pass("jobs: дедупликация активного задания");

  const claimed = await claimJob({ workerId: "smoke-a", kinds: ["project.archive"] });
  assert.equal(claimed?.id, queued.id);
  const other = await claimJob({ workerId: "smoke-b", kinds: ["project.archive"] });
  assert.ok(other === null || other.id !== queued.id, "задание не должно достаться двум воркерам");
  pass("jobs: claimJob (FOR UPDATE SKIP LOCKED)");

  // 6. Завершение задания: UPDATE и чтение состояния.
  await finishJob(queued.id, { state: "done", done: 1, total: 1, resultJson: "{}" });
  assert.equal((await jobById(queued.id))?.state, "done");
  pass("jobs: finishJob + чтение состояния");

  console.log("[pg-smoke] проверок прошло: " + checks.length);
} catch (error) {
  console.error("[pg-smoke] FAIL: " + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
} finally {
  await closeStorage().catch(() => undefined);
}
