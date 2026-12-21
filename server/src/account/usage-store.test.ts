import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { platformDay } from "./usage-week.js";

// Свой каталог данных: дневной файл расходов общий для всех тестов, и параллельный файл
// (usage-cost.test.ts) мог перезаписать его — тест пула токенов падал через раз.
process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "usage-store-"));

const { consumeAgentRun, consumeUsage, getBillingHistory, getCreditBudget, getTokenBudget, getUsageSnapshot, recordRunUsage, UsageLimitError } =
  await import("./usage-store.js");
const { grantSubscription } = await import("../billing/store.js");
const { createCreditPurchase, creditBalance, markCreditPurchasePaid } = await import("../billing/credit-store.js");

test("daily free quota blocks the next run and usage is isolated per account", async () => {
  const userId = "quota-test-" + randomUUID();
  const otherUserId = "quota-test-" + randomUUID();
  for (let index = 0; index < 10; index++) await consumeUsage(userId, "agentRuns", "free");
  await assert.rejects(
    () => consumeUsage(userId, "agentRuns", "free"),
    (error: unknown) => error instanceof UsageLimitError && error.limit === 10 && error.used === 10,
  );
  const own = await getUsageSnapshot(userId);
  const other = await getUsageSnapshot(otherUserId);
  assert.equal(own.agentRuns, 10);
  assert.equal(own.agentRunsWeek, 10);
  assert.equal(own.browserChecks, 0);
  assert.equal(other.agentRuns, 0);
  assert.equal(other.agentRunsWeek, 0);
});

/**
 * Дневная квота обнуляется в 00:00 по Москве. Проверяем обе стороны границы: в полночь по
 * Москве (21:30 UTC) дня ещё тот же — лимит исчерпан; в 00:30 по Москве (21:30 UTC) уже новый
 * день — запуск снова доступен, хотя неделя не закончилась.
 */
test("free agent quota resets on the next platform day, not on the next week", async () => {
  const userId = "quota-day-reset-" + randomUUID();
  const morning = new Date("2026-01-05T12:00:00.000Z");
  const lateEvening = new Date("2026-01-05T20:30:00.000Z"); // 23:30 по Москве — тот же день
  const afterMidnight = new Date("2026-01-05T21:30:00.000Z"); // 00:30 по Москве — уже вторник
  for (let index = 0; index < 10; index++) await consumeUsage(userId, "agentRuns", "free", morning);
  await assert.rejects(() => consumeUsage(userId, "agentRuns", "free", lateEvening), UsageLimitError);
  const nextDay = await consumeUsage(userId, "agentRuns", "free", afterMidnight);
  assert.equal(nextDay.date, "2026-01-06");
  assert.equal(nextDay.agentRuns, 1, "во второй день запуск снова доступен");
  const nextSnapshot = await getUsageSnapshot(userId, afterMidnight);
  assert.equal(nextSnapshot.agentRunsWeek, 11, "недельный счётчик для истории складывает оба дня");
  assert.equal(nextSnapshot.weekStart, "2026-01-05");
});

/**
 * На платном тарифе дневного лимита нет: расход ограничивают кредиты, а счётчик запусков остаётся
 * только для истории. Проверяем больше прежнего потолка в 100 запусков.
 */
test("paid plans do not stop runs at a daily cap: credits are the limit", async () => {
  const userId = "quota-paid-" + randomUUID();
  for (let index = 0; index < 120; index++) await consumeUsage(userId, "agentRuns", "pro");
  assert.equal((await getUsageSnapshot(userId)).agentRuns, 120);
});

/**
 * Браузерная проверка — режим запуска, а не квота тарифа. Счётчик остаётся для аналитики, но
 * больше не останавливает проверку: расход ограничивают кредиты и лимит шагов агента.
 */
test("browser checks are counted but no longer have a daily plan cap", async () => {
  const userId = "quota-test-" + randomUUID();
  for (let index = 0; index < 8; index++) await consumeUsage(userId, "browserChecks", "free");
  assert.equal((await getUsageSnapshot(userId)).browserChecks, 8);
});

/** Изображения — отдельная дневная квота: пять на «Старте», двадцать на платных тарифах. */
test("free plan allows five generated images per day", async () => {
  const userId = "quota-images-" + randomUUID();
  for (let index = 0; index < 5; index++) await consumeUsage(userId, "images", "free");
  assert.equal((await getUsageSnapshot(userId)).images, 5);
  await assert.rejects(
    () => consumeUsage(userId, "images", "free"),
    (error: unknown) => error instanceof UsageLimitError && error.limit === 5 && error.used === 5,
  );
  await assert.doesNotReject(() => consumeUsage(userId, "images", "pro"));
});

/**
 * Свой AI-провайдер проекта: запуск идёт за счёт пользователя (его ключ и его модель), поэтому дневная
 * квота встроенной модели к нему не применяется. Проверяются обе стороны: запуски со своим
 * провайдером не тратят квоту платформы, а запуски без него — тратят.
 */
test("a run on the project's own provider does not spend the platform quota", async () => {
  const userId = "quota-own-provider-" + randomUUID();
  for (let index = 0; index < 15; index++) await consumeAgentRun(userId, { ownProvider: true });
  assert.equal((await getUsageSnapshot(userId)).agentRuns, 0, "запуски за свой счёт не считаются");
  // Квота платформы осталась целой: на встроенной модели доступны все 10 запусков дня.
  for (let index = 0; index < 10; index++) await consumeAgentRun(userId, { ownProvider: false });
  assert.equal((await getUsageSnapshot(userId)).agentRuns, 10);
  assert.equal((await getUsageSnapshot(userId)).agentRunsWeek, 10);
  await assert.rejects(() => consumeAgentRun(userId, { ownProvider: false }), UsageLimitError);
  // И даже с исчерпанной квотой платформы свой провайдер продолжает работать.
  await assert.doesNotReject(() => consumeAgentRun(userId, { ownProvider: true }));
  assert.equal((await getUsageSnapshot(userId)).agentRuns, 10);
});

/**
 * Пул токенов читается из фактического расхода модели (`model_usage`), поэтому отдельного
 * счётчика нет и расхождение невозможно. На бесплатном тарифе пула нет: `limit: 0`, шкалу не рисуем.
 */
test("the monthly token budget reads real model usage, and the free plan has no pool", async () => {
  const userId = "token-pool-" + randomUUID();
  const empty = await getTokenBudget(userId, "free");
  assert.equal(empty.limit, 0, "на бесплатном тарифе пула нет");
  assert.equal(empty.remaining, 0);
  assert.match(empty.month, /^\d{4}-\d{2}$/);

  await recordRunUsage(userId, {
    runId: randomUUID(),
    projectId: "token-pool-project",
    model: "test-model",
    promptTokens: 400,
    completionTokens: 600,
    estimated: false,
  });
  const paid = await getTokenBudget(userId, "pro");
  assert.equal(paid.used, 1000, "пул считает и промпт, и ответ модели");
  assert.equal(paid.remaining, paid.limit - 1000);
  assert.equal(paid.month, empty.month);

  const credits = await getCreditBudget(userId, "pro");
  assert.equal(credits.limit, 8_000);
  assert.equal(credits.used, 1, "старая строка без credits оценивается как 10 000 токенов = 1 кредит");
  assert.equal((await getCreditBudget(userId, "free")).limit, 0);
});

test("кредиты читаются из model_usage, а новые запуски пишут точное списание", async () => {
  const userId = "credit-budget-" + randomUUID();
  await recordRunUsage(userId, {
    runId: randomUUID(),
    projectId: "credit-project",
    model: "max-upstream",
    modelId: "max",
    promptTokens: 1_000_000,
    completionTokens: 100_000,
    credits: 7,
    estimated: false,
  });
  const budget = await getCreditBudget(userId, "team");
  assert.equal(budget.month, platformDay().slice(0, 7));
  assert.equal(budget.used, 7);
  assert.equal(budget.limit, 16_000);
  assert.equal(budget.remaining, 15_993);
});

test("purchased credits cover the overage above the monthly plan and do not reset next month", async () => {
  const userId = "credit-topup-" + randomUUID();
  await grantSubscription({ userId, plan: "pro" });
  const purchase = await createCreditPurchase({
    userId,
    packId: "credits-1000",
    credits: 1_000,
    amount: 290,
  });
  await markCreditPurchasePaid(purchase.invId);

  await recordRunUsage(userId, {
    runId: randomUUID(),
    projectId: "credit-topup-project",
    model: "max-upstream",
    modelId: "max",
    promptTokens: 1_000,
    completionTokens: 100,
    credits: 8_001,
    estimated: false,
  });
  const budget = await getCreditBudget(userId, "pro");
  assert.equal(budget.used, 8_001);
  assert.equal(budget.planLimit, 8_000);
  assert.equal(budget.purchased, 999, "сверх тарифа списан ровно один кредит из докупки");
  assert.equal(budget.limit, 8_999);
  assert.equal(budget.remaining, 998);
  assert.equal(await creditBalance(userId), 999);

  // Смена календарного месяца сбрасывает только кредиты тарифа, но не докупленный остаток.
  const now = new Date();
  const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 12));
  const resetBudget = await getCreditBudget(userId, "pro", nextMonth);
  assert.equal(resetBudget.used, 0);
  assert.equal(resetBudget.purchased, 999);
  assert.equal(resetBudget.limit, 8_999);

  // Следующий запуск снова уходит за месячный лимит: докупка расходуется до нуля, не в минус.
  await recordRunUsage(userId, {
    runId: randomUUID(),
    projectId: "credit-topup-project",
    model: "max-upstream",
    modelId: "max",
    promptTokens: 2_000,
    completionTokens: 200,
    credits: 2_000,
    estimated: false,
  });
  const exhausted = await getCreditBudget(userId, "pro");
  assert.equal(exhausted.purchased, 0);
  assert.equal((await creditBalance(userId)), 0);
  assert.equal(exhausted.remaining, 0);
});

test("the daily web search quota grows with the plan and is counted separately", async () => {
  const userId = "quota-search-" + randomUUID();
  for (let index = 0; index < 24; index++) await consumeUsage(userId, "webSearches", "free");
  const snapshot = await consumeUsage(userId, "webSearches", "free");
  assert.equal(snapshot.webSearches, 25);
  assert.equal(snapshot.agentRuns, 0, "поиски не тратят квоту запусков");
  await assert.rejects(
    () => consumeUsage(userId, "webSearches", "free"),
    (error: unknown) => error instanceof UsageLimitError && error.limit === 25 && error.kind === "webSearches",
  );
  // Платный тариф даёт больше поисков — граница берётся из каталога, а не из константы.
  await assert.doesNotReject(() => consumeUsage(userId, "webSearches", "pro"));
});

/**
 * Вкладка биллинга читает недельную историю: пустые дни в ней обязаны остаться на месте, иначе
 * график врал бы о перерывах, а подпись «сегодня» съезжала бы на вчера.
 */
test("billing history returns a zero-filled week with today's usage in the last day", async () => {
  const userId = "billing-history-" + randomUUID();
  await consumeUsage(userId, "agentRuns", "free");
  await consumeUsage(userId, "webSearches", "free");
  const history = await getBillingHistory(userId, 7);
  assert.equal(history.days.length, 7);
  const today = history.days[6];
  assert.equal(today.date, platformDay());
  assert.equal(today.agentRuns, 1);
  assert.equal((await getUsageSnapshot(userId)).agentRunsWeek, 1);
  assert.equal(today.webSearches, 1);
  assert.equal(today.browserChecks, 0);
  assert.deepEqual(
    { runs: today.runs, prompt: today.promptTokens },
    { runs: 0, prompt: 0 },
    "без прогонов модели расходов за день нет",
  );
  const yesterday = history.days[5];
  assert.equal(yesterday.agentRuns + yesterday.browserChecks + yesterday.webSearches, 0);
});

test("concurrent reservations never exceed the daily quota", async () => {
  const userId = "quota-concurrency-" + randomUUID();
  const results = await Promise.allSettled(
    Array.from({ length: 20 }, () => consumeUsage(userId, "agentRuns", "free")),
  );
  assert.equal(results.filter(result => result.status === "fulfilled").length, 10);
  assert.equal(results.filter(result => result.status === "rejected" && result.reason instanceof UsageLimitError).length, 10);
  assert.equal((await getUsageSnapshot(userId)).agentRuns, 10);
  assert.equal((await getUsageSnapshot(userId)).agentRunsWeek, 10);
});
