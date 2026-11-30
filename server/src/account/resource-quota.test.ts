import test from "node:test";
import assert from "node:assert/strict";

/**
 * Предел одновременных контейнеров аккаунта: один на всех тарифах, переменная хоста может
 * переопределить число. Дневной квоты минут у песочницы нет.
 */
delete process.env.SANDBOX_MAX_PER_USER;

const quota = await import("./resource-quota.js");

test("параллельный контейнер один на всех тарифах", () => {
  // Правило продукта: один контейнер на аккаунт независимо от тарифа — агент всё равно один.
  for (const plan of ["free", "pro", "team"] as const) {
    assert.equal(quota.concurrentSandboxLimitFor(plan), 1, plan);
  }
});

test("SANDBOX_MAX_PER_USER переопределяет тариф, 0 — без ограничения на аккаунт", () => {
  try {
    process.env.SANDBOX_MAX_PER_USER = "1";
    assert.equal(quota.concurrentSandboxLimitFor("team"), 1);
    process.env.SANDBOX_MAX_PER_USER = "0";
    assert.equal(quota.concurrentSandboxLimitFor("free"), 0);
  } finally {
    delete process.env.SANDBOX_MAX_PER_USER;
  }
});
