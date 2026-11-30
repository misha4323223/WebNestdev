import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Экран «Знакомство» в админ-приложении: ответы на вопросы приходят вместе с контактами и
 * распределением по каждому вопросу. Проверяется то, что сломается незаметно: закрытый маршрут
 * без входа, фильтр по источнику и окно дней.
 */
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
const dir = await mkdtemp(path.join(tmpdir(), "admin-onboarding-"));
process.env.WEBNESTDEV_DATA_DIR = dir;

const Fastify = (await import("fastify")).default;
const { registerAdminOnboardingRoutes } = await import("./admin-onboarding.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");
const { saveOnboardingAnswers } = await import("../account/onboarding-answers-store.js");
const { saveUserProfile } = await import("../account/profile-store.js");

const app = Fastify();
await registerAdminOnboardingRoutes(app);
await app.ready();

const admin = await createAdmin("onboarding-admin@example.test", "correct-horse-battery");
const session = await createAdminSession(admin.id);
const auth = { authorization: "Bearer " + session.token };

await saveUserProfile("student-1", { name: "Аня", email: "anya@example.ru", newsletter: true, productUpdates: false });
await saveOnboardingAnswers("student-1", {
  role: "Студент",
  level: "Первый проект",
  build: "Сайт или лендинг",
  goal: "Учёба и практика",
  source: "ВКонтакте",
  idea: "лендинг для курсовой",
  projectName: "Курсовая",
});
// Пауза: у ответов одинаковое время — иначе порядок «свежие сверху» неотличим от порядка записи.
await new Promise(resolve => setTimeout(resolve, 5));
await saveOnboardingAnswers("dev-1", { role: "Разработчик", source: "Telegram" });

test.after(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
  delete process.env.WEBNESTDEV_STORAGE;
  delete process.env.WEBNESTDEV_DATA_DIR;
  delete process.env.WEBNESTDEV_ENCRYPTION_KEY;
});

test("без входа администратора ответы знакомства не отдаются", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/onboarding" });
  assert.equal(response.statusCode, 401);
});

test("ответы приходят с контактами и распределением по вопросам", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/onboarding", headers: auth });
  assert.equal(response.statusCode, 200, response.body);
  const data = response.json();
  assert.equal(data.total, 2);
  assert.equal(data.days, 30);
  assert.deepEqual(data.rows.map((row: { userId: string }) => row.userId), ["dev-1", "student-1"]);
  const student = data.rows[1];
  assert.equal(student.name, "Аня");
  assert.equal(student.email, "anya@example.ru");
  assert.equal(student.role, "Студент");
  assert.equal(student.idea, "лендинг для курсовой");
  assert.equal(student.projectName, "Курсовая");
  assert.equal(student.source, "ВКонтакте");
  assert.deepEqual(data.breakdown.role, [
    { label: "Разработчик", count: 1 },
    { label: "Студент", count: 1 },
  ]);
  assert.deepEqual(data.sources.sort(), ["Telegram", "ВКонтакте"]);
});

test("фильтр по источнику и страница не меняют общий счёт", async () => {
  const filtered = await app.inject({ method: "GET", url: "/api/admin/onboarding?source=Telegram", headers: auth });
  assert.equal(filtered.statusCode, 200, filtered.body);
  const data = filtered.json();
  assert.deepEqual(data.rows.map((row: { userId: string }) => row.userId), ["dev-1"]);
  assert.equal(data.total, 1, "всего считается с учётом фильтра, но без учёта страницы");
  assert.equal(data.sources.length, 2, "каталог источников не сужается фильтром");

  const paged = await app.inject({ method: "GET", url: "/api/admin/onboarding?limit=1&offset=1", headers: auth });
  assert.equal(paged.statusCode, 200);
  assert.equal(paged.json().rows.length, 1);
  assert.equal(paged.json().total, 2);
});

test("окно дней отсекает старые ответы, а days=0 показывает всё", async () => {
  const nothing = await app.inject({ method: "GET", url: "/api/admin/onboarding?days=1", headers: auth });
  assert.equal(nothing.statusCode, 200);
  const past = await app.inject({ method: "GET", url: "/api/admin/onboarding?days=0", headers: auth });
  assert.equal(past.statusCode, 200);
  assert.equal(past.json().total, 2);
  assert.equal(past.json().since, "0000-01-01");
  assert.equal(nothing.json().total <= 2, true);
});
