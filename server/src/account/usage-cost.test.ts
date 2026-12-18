import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// Свой каталог данных: параллельный usage-store.test.ts пишет тот же дневной файл расходов.
process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "usage-cost-"));

const { getBillingHistory, getCostSnapshot, platformPricing, recordRunUsage } = await import("./usage-store.js");

/** Списание после полуночи по Москве должно попадать в новый день графика, а не во вчерашний. */
test("spending after Moscow midnight lands on the new day, including old UTC-keyed rows", async () => {
  const now = new Date("2026-12-18T22:30:00.000Z");
  const userId = "cost-moscow-day-" + randomUUID();
  await recordRunUsage(userId, {
    runId: randomUUID(),
    projectId: "project-day",
    model: "m",
    modelId: "mini",
    promptTokens: 100,
    completionTokens: 50,
    credits: 4,
    estimated: false,
  }, now);
  const snapshot = await getCostSnapshot(userId, new Date("2026-12-18T22:35:00.000Z"));
  assert.equal(snapshot.date, "2026-12-19");
  assert.equal(snapshot.runs, 1);
  const history = await getBillingHistory(userId, 7, new Date("2026-12-18T22:35:00.000Z"));
  assert.equal(history.days[6].date, "2026-12-19");
  assert.equal(history.days[6].credits, 4);
  assert.equal(history.days[5].date, "2026-12-18");
  assert.equal(history.days[5].credits, 0);

  // Старая строка лежит в UTC-файле 18 декабря, но по отметке времени относится к 19-му.
  const legacyUserId = "cost-moscow-legacy-" + randomUUID();
  const dir = path.join(process.env.WEBNESTDEV_DATA_DIR!, "account", "costs");
  await mkdir(dir, { recursive: true });
  const legacy = {
    id: randomUUID(), userId: legacyUserId, date: "2026-12-18", projectId: "project-day", conversationId: "",
    model: "m", modelId: "mini", promptTokens: 100, completionTokens: 50, cachedPromptTokens: 0,
    credits: 6, estimated: false, createdAt: "2026-12-18T22:20:00.000Z",
  };
  await writeFile(path.join(dir, "2026-12-18.json"), JSON.stringify([legacy]));
  const legacyHistory = await getBillingHistory(legacyUserId, 7, new Date("2026-12-18T22:35:00.000Z"));
  assert.equal(legacyHistory.days[6].date, "2026-12-19");
  assert.equal(legacyHistory.days[6].credits, 6);
  assert.equal(legacyHistory.days[5].credits, 0);
});

test("run usage is recorded per user and cost is estimated from configured prices",async()=>{
  process.env.PLATFORM_AI_PRICE_INPUT_PER_MILLION="1";
  process.env.PLATFORM_AI_PRICE_OUTPUT_PER_MILLION="2";
  process.env.PLATFORM_AI_PRICE_CURRENCY="RUB";
  try{
    const userId="cost-test-"+randomUUID();
    const empty=await getCostSnapshot(userId);
    assert.equal(empty.runs,0);
    assert.equal(empty.costEstimate,0);
    assert.equal(empty.lastRun,null);
    await recordRunUsage(userId,{runId:randomUUID(),projectId:"project-1",model:"model-1",promptTokens:1_000_000,completionTokens:500_000,estimated:false});
    const snapshot=await getCostSnapshot(userId);
    assert.equal(snapshot.runs,1);
    assert.equal(snapshot.promptTokens,1_000_000);
    assert.equal(snapshot.completionTokens,500_000);
    assert.equal(snapshot.exact,true);
    assert.equal(snapshot.pricesConfigured,true);
    assert.equal(snapshot.currency,"RUB");
    assert.equal(snapshot.costEstimate,2);
    assert.equal(snapshot.lastRun?.costEstimate,2);
    assert.equal("model" in (snapshot.lastRun ?? {}), false, "upstream-модель не уходит в пользовательский ответ");
  }finally{
    delete process.env.PLATFORM_AI_PRICE_INPUT_PER_MILLION;
    delete process.env.PLATFORM_AI_PRICE_OUTPUT_PER_MILLION;
    delete process.env.PLATFORM_AI_PRICE_CURRENCY;
  }
});

test("model usage is grouped by public NestDev names and never leaks the upstream model", async () => {
  const userId = "cost-models-" + randomUUID();
  await recordRunUsage(userId, {
    runId: randomUUID(),
    projectId: "project-models",
    model: "anthropic/claude-sonnet",
    modelId: "max",
    promptTokens: 1_200,
    completionTokens: 300,
    estimated: false,
  });
  await recordRunUsage(userId, {
    runId: randomUUID(),
    projectId: "project-models",
    model: "deepseek/deepseek-v4.1-flash",
    modelId: "mini",
    promptTokens: 800,
    completionTokens: 200,
    estimated: false,
  });

  const snapshot = await getCostSnapshot(userId);
  const max = snapshot.models.find(model => model.id === "max");
  const mini = snapshot.models.find(model => model.id === "mini");
  assert.deepEqual(max, { id: "max", name: "NestDev Max", promptTokens: 1_200, completionTokens: 300, runs: 1 });
  assert.deepEqual(mini, { id: "mini", name: "NestDev Mini", promptTokens: 800, completionTokens: 200, runs: 1 });
  assert.equal(JSON.stringify(snapshot.models).includes("anthropic"), false, "upstream-модель не уходит в пользовательский ответ");
  assert.equal(JSON.stringify(snapshot.models).includes("deepseek"), false, "upstream-модель не уходит в пользовательский ответ");
});

test("cached prompt tokens are stored with the run and shown in cost and history",async()=>{
  const userId="cost-cache-"+randomUUID();
  await recordRunUsage(userId,{runId:randomUUID(),projectId:"project-cache",conversationId:"conv-cache",model:"deepseek/deepseek-v4.1-flash",promptTokens:1000,completionTokens:100,cachedPromptTokens:800,estimated:false});
  const snapshot=await getCostSnapshot(userId);
  assert.equal(snapshot.cachedPromptTokens,800);
  assert.equal(snapshot.lastRun?.cachedPromptTokens,800);
  const history=await getBillingHistory(userId,7);
  assert.equal(history.days[6].cachedPromptTokens,800);
});

test("without pricing the snapshot has no money value and users stay isolated",async()=>{
  delete process.env.PLATFORM_AI_PRICE_INPUT_PER_MILLION;
  delete process.env.PLATFORM_AI_PRICE_OUTPUT_PER_MILLION;
  assert.equal(platformPricing(),null);
  const userId="cost-test-"+randomUUID();
  const otherUserId="cost-test-"+randomUUID();
  await recordRunUsage(userId,{runId:randomUUID(),projectId:"project-2",conversationId:"conv-1",model:"model-2",promptTokens:200,completionTokens:100,estimated:true});
  const snapshot=await getCostSnapshot(userId);
  const other=await getCostSnapshot(otherUserId);
  assert.equal(snapshot.runs,1);
  assert.equal(snapshot.exact,false);
  assert.equal(snapshot.pricesConfigured,false);
  assert.equal(snapshot.costEstimate,null);
  assert.equal(snapshot.lastRun?.exact,false);
  assert.equal(other.runs,0);
});
