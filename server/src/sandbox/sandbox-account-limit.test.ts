import test from "node:test";
import assert from "node:assert/strict";

/**
 * Очередь аккаунта: второй контейнер одного человека ждёт своего места и не занимает место хоста.
 * Дневной квоты минут у песочницы нет, поэтому проверяется только очередь.
 */
process.env.NODE_ENV = "test";
process.env.SANDBOX_MAX_CONCURRENT = "3";
process.env.SANDBOX_MAX_PER_USER = "1";
process.env.SANDBOX_QUEUE_TIMEOUT_MS = "5000";

const { withSandboxSlot, resetSandboxLimiters, accountSandboxStats } = await import("./sandbox-limiter.js");

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

const tick = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));

test.beforeEach(() => resetSandboxLimiters());

test("второй контейнер аккаунта ждёт, а другой аккаунт проходит без ожидания", async () => {
  const holding = deferred();
  const first = withSandboxSlot(async () => {
    await holding.promise;
  }, { userId: "account-a" });
  await tick();

  let otherRan = false;
  await withSandboxSlot(async () => {
    otherRan = true;
  }, { userId: "account-b" });
  assert.equal(otherRan, true, "чужое место не занимает очередь второго аккаунта");

  let secondRan = false;
  const second = withSandboxSlot(async () => {
    secondRan = true;
  }, { userId: "account-a" });
  await tick(60);
  assert.equal(secondRan, false, "второй контейнер того же аккаунта ждёт освобождения своего места");
  assert.equal(accountSandboxStats("account-a").active, 1);

  holding.resolve();
  await first;
  await second;
  assert.equal(secondRan, true);
});

test("без владельца команда идёт только под потолком хоста", async () => {
  assert.equal(await withSandboxSlot(async () => "ок"), "ок");
});
