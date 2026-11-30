import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Ответы знакомства сохраняются по одному и не стирают друг друга — это главное, что должно
 * работать: человек выбирает вариант на одном вопросе, а на сервере остаётся и предыдущий ответ.
 * Заодно проверяются окно выборки, фильтр по источнику и распределение для админки.
 *
 * Переменные выставляются до импорта: каталог данных читается при загрузке модуля.
 */
const dir = await mkdtemp(path.join(tmpdir(), "onboarding-answers-"));
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = dir;

const {
  getOnboardingAnswers, listOnboardingAnswers, onboardingAnswerBreakdown, saveOnboardingAnswers,
} = await import("./onboarding-answers-store.js");
const { saveUserProfile } = await import("./profile-store.js");

const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();

test("ответы сохраняются порциями и не стирают друг друга", async () => {
  const first = await saveOnboardingAnswers("user-1", { role: "Студент" });
  assert.equal(first.role, "Студент");
  assert.equal(first.level, "", "незаполненный вопрос остаётся пустым");

  const second = await saveOnboardingAnswers("user-1", { level: "Первый проект" });
  assert.equal(second.role, "Студент", "новый ответ не стирает предыдущий");
  assert.equal(second.level, "Первый проект");
  assert.equal(second.createdAt, first.createdAt, "дата знакомства не сдвигается");

  const third = await saveOnboardingAnswers("user-1", {
    build: "Сайт или лендинг",
    goal: "Учёба и практика",
    source: "ВКонтакте",
    idea: "  лендинг студии  ",
    projectName: "Студия",
  });
  assert.equal(third.build, "Сайт или лендинг");
  assert.equal(third.goal, "Учёба и практика");
  assert.equal(third.source, "ВКонтакте");
  assert.equal(third.idea, "лендинг студии", "пробелы вокруг ответа убираются");
  assert.equal(third.projectName, "Студия");
  assert.deepEqual(await getOnboardingAnswers("user-1"), third);

  assert.equal(await getOnboardingAnswers("unknown"), null);
});

test("страница ответов отдаёт свежие сверху и контакты из профиля", async () => {
  await saveUserProfile("user-1", { name: "Иван", email: "IVAN@Example.RU", newsletter: true, productUpdates: false });
  await saveOnboardingAnswers("user-2", { role: "Разработчик", source: "Telegram" });

  const page = await listOnboardingAnswers({ since: "0000-01-01", limit: 10, offset: 0 });
  assert.equal(page.total >= 2, true);
  assert.equal(page.rows[0].userId, "user-2", "последний ответ — первый в списке");
  assert.equal(page.rows[1].name, "Иван");
  assert.equal(page.rows[1].email, "ivan@example.ru", "почта берётся из профиля в нижнем регистре");
  assert.equal(page.rows[0].name, "", "без профиля имя пустое, а не выдумано");

  const filtered = await listOnboardingAnswers({ since: "0000-01-01", source: "Telegram", limit: 10, offset: 0 });
  assert.deepEqual(filtered.rows.map(row => row.userId), ["user-2"]);

  const paged = await listOnboardingAnswers({ since: "0000-01-01", limit: 1, offset: 1 });
  assert.equal(paged.rows.length, 1);
  assert.equal(paged.total, page.total, "всего считается без учёта страницы");

  const fresh = await listOnboardingAnswers({ since: old, limit: 10, offset: 0 });
  assert.equal(fresh.total, page.total, "сорокадневной давности окно всё ещё видит эти ответы");
  const future = await listOnboardingAnswers({ since: new Date(Date.now() + 60_000).toISOString(), limit: 10, offset: 0 });
  assert.equal(future.total, 0, "будущая граница окна не показывает ничего");
});

test("распределение считает каждый вопрос отдельно и пропускает пустые", async () => {
  await saveOnboardingAnswers("user-3", { role: "Студент", source: "ВКонтакте" });
  const breakdown = await onboardingAnswerBreakdown("0000-01-01");
  const role = Object.fromEntries(breakdown.role.map(item => [item.label, item.count]));
  assert.equal(role["Студент"], 2);
  assert.equal(role["Разработчик"], 1);
  assert.equal(role[""], undefined, "пустые ответы в распределение не попадают");
  const source = Object.fromEntries(breakdown.source.map(item => [item.label, item.count]));
  assert.equal(source["ВКонтакте"], 2);
  assert.equal(source["Telegram"], 1);
  assert.deepEqual(breakdown.level.map(item => item.label).sort(), ["Первый проект"]);
});

test.after(async () => {
  await rm(dir, { recursive: true, force: true });
  delete process.env.WEBNESTDEV_STORAGE;
  delete process.env.WEBNESTDEV_DATA_DIR;
});
