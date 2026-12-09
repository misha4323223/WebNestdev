import test from "node:test";
import assert from "node:assert/strict";
import { planQuota } from "./quota-report.js";
import { PLAN_CATALOG } from "./plans.js";

test("лимиты в отчёте берутся из каталога тарифов, а не из копии чисел", () => {
  for (const plan of ["free", "pro", "team"] as const) {
    const quota = planQuota(plan);
    assert.equal(quota.projectLimit, PLAN_CATALOG[plan].limits.projects);
    assert.equal(quota.functionLimitPerSite, PLAN_CATALOG[plan].limits.functionsPerSite);
    assert.equal(quota.storageLimitBytes, PLAN_CATALOG[plan].limits.storageBytes);
    assert.equal(quota.tokenLimit, PLAN_CATALOG[plan].limits.agentTokensPerMonth);
  }
});

test("на бесплатном тарифе токенного пула нет, а проекты и место есть", () => {
  const quota = planQuota("free");
  assert.equal(quota.tokenLimit, 0);
  assert.equal(quota.projectLimit, 3);
  assert.ok(quota.storageLimitBytes > 0);
});
