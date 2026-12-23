import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Витрина тарифов для админки: форма сохраняет базовую цену и скидку, а ответ сразу
 * показывает итоговую сумму, которую увидит человек и получит Робокасса.
 */
process.env.WEBNESTDEV_STORAGE = "json";
const root = await mkdtemp(path.join(tmpdir(), "admin-plans-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const Fastify = (await import("fastify")).default;
const { registerAdminPlanRoutes } = await import("./admin-plans.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");

const app = Fastify();
await registerAdminPlanRoutes(app);
await app.ready();

const admin = await createAdmin("plans-admin@example.test", "correct-horse-battery");
const session = await createAdminSession(admin.id);
const auth = { authorization: "Bearer " + session.token };

test.after(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

test("тарифы без сессии администратора недоступны", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/plans" });
  assert.equal(response.statusCode, 401);
});

test("админка меняет название, описание, цену и скидку, а ответ сразу считает итог", async () => {
  const before = await app.inject({ method: "GET", url: "/api/admin/plans", headers: auth });
  assert.equal(before.statusCode, 200);
  const beforeBody = before.json() as { plans: Array<{ id: string; name: string; priceRub: number; discountPercent: number }> };
  assert.equal(beforeBody.plans.find(plan => plan.id === "pro")?.name, "Плюс");
  assert.equal(beforeBody.plans.find(plan => plan.id === "pro")?.priceRub, 1_500);

  const saved = await app.inject({
    method: "POST",
    url: "/api/admin/plans",
    headers: { ...auth, "content-type": "application/json" },
    payload: {
      pro: { name: "Профи", description: "Для постоянной работы", features: ["6 проектов", "Свой домен на каждый сайт"], priceRub: 1200, discountPercent: 25 },
      team: { name: "Студия", description: "Для нескольких продуктов", features: ["15 проектов"], priceRub: 3000, discountPercent: 0 },
    },
  });
  assert.equal(saved.statusCode, 200);
  const body = saved.json() as { saved: boolean; plans: Array<{ id: string; name: string; features: string[]; priceLabel: string; basePriceLabel: string; discountPercent: number }> };
  assert.equal(body.saved, true);
  const pro = body.plans.find(plan => plan.id === "pro");
  assert.ok(pro);
  assert.equal(pro.name, "Профи");
  assert.deepEqual(pro.features, ["Личный тариф: без компаний и отделов", "6 проектов", "Свой домен на каждый сайт", "База данных 128 МБ", "20 изображений в день · 10 кредитов за изображение", "Видео: ролик 5 секунд — 130 кредитов", "До 5 функций на сайт", "Импорт репозитория до 600 МБ", "Git-репозитории: подключение и отправка коммитов", "Скачивание проекта одним кликом", "Своя модель агента по OpenAI-совместимому API"]);
  assert.equal(pro.discountPercent, 25);
  assert.equal(pro.basePriceLabel.replace(/\u00a0/g, " "), "1 200 ₽");
  assert.equal(pro.priceLabel, "900 ₽", "в счёт и на витрину идёт цена со скидкой");

  const after = await app.inject({ method: "GET", url: "/api/admin/plans", headers: auth });
  assert.equal(after.statusCode, 200);
  const afterBody = after.json() as { plans: Array<{ id: string; name: string; features: string[]; priceLabel: string }> };
  assert.equal(afterBody.plans.find(plan => plan.id === "pro")?.name, "Профи");
  assert.deepEqual(afterBody.plans.find(plan => plan.id === "pro")?.features, ["Личный тариф: без компаний и отделов", "6 проектов", "Свой домен на каждый сайт", "База данных 128 МБ", "20 изображений в день · 10 кредитов за изображение", "Видео: ролик 5 секунд — 130 кредитов", "До 5 функций на сайт", "Импорт репозитория до 600 МБ", "Git-репозитории: подключение и отправка коммитов", "Скачивание проекта одним кликом", "Своя модель агента по OpenAI-совместимому API"]);
  assert.equal(afterBody.plans.find(plan => plan.id === "pro")?.priceLabel, "900 ₽");
});

test("слишком большая скидка отклоняется, а прежние настройки остаются", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/plans",
    headers: { ...auth, "content-type": "application/json" },
    payload: {
      pro: { name: "Профи", description: "Для постоянной работы", priceRub: 1200, discountPercent: 95 },
      team: { name: "Студия", description: "Для нескольких продуктов", priceRub: 3000, discountPercent: 0 },
    },
  });
  assert.equal(response.statusCode, 400);

  const after = await app.inject({ method: "GET", url: "/api/admin/plans", headers: auth });
  const body = after.json() as { plans: Array<{ id: string; name: string; priceLabel: string; features: string[] }> };
  assert.equal(body.plans.find(plan => plan.id === "pro")?.name, "Профи");
  assert.equal(body.plans.find(plan => plan.id === "pro")?.priceLabel, "900 ₽");
  assert.deepEqual(body.plans.find(plan => plan.id === "pro")?.features, ["Личный тариф: без компаний и отделов", "6 проектов", "Свой домен на каждый сайт", "База данных 128 МБ", "20 изображений в день · 10 кредитов за изображение", "Видео: ролик 5 секунд — 130 кредитов", "До 5 функций на сайт", "Импорт репозитория до 600 МБ", "Git-репозитории: подключение и отправка коммитов", "Скачивание проекта одним кликом", "Своя модель агента по OpenAI-совместимому API"], "отклонённая форма не стёрла пункты");
});

test("старый админ без поля features продолжает сохранять тариф", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/plans",
    headers: { ...auth, "content-type": "application/json" },
    payload: {
      pro: { name: "Профи", description: "Для постоянной работы", priceRub: 1200, discountPercent: 25 },
      team: { name: "Студия", description: "Для нескольких продуктов", priceRub: 3000, discountPercent: 0 },
    },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json() as { saved: boolean; plans: Array<{ id: string; features: string[] }> };
  assert.equal(body.saved, true);
  assert.deepEqual(body.plans.find(plan => plan.id === "pro")?.features, ["Личный тариф: без компаний и отделов", "6 проектов", "Свой домен на каждый сайт", "База данных 128 МБ", "20 изображений в день · 10 кредитов за изображение", "Видео: ролик 5 секунд — 130 кредитов", "До 5 функций на сайт", "Импорт репозитория до 600 МБ", "Git-репозитории: подключение и отправка коммитов", "Скачивание проекта одним кликом", "Своя модель агента по OpenAI-совместимому API"], "старый клиент не стирает пункты");
});

test("годовая скидка меняется в админке и не стирается старым клиентом", async () => {
  const payload = (annual?: number) => ({
    pro: { name: "Плюс", description: "Для регулярной разработки", priceRub: 1500, discountPercent: 0, ...(annual === undefined ? {} : { annualDiscountPercent: annual }) },
    team: { name: "Премиум", description: "Для больших проектов", priceRub: 2500, discountPercent: 0, ...(annual === undefined ? {} : { annualDiscountPercent: annual }) },
  });
  const saved = await app.inject({
    method: "POST",
    url: "/api/admin/plans",
    headers: { ...auth, "content-type": "application/json" },
    payload: payload(20),
  });
  assert.equal(saved.statusCode, 200);
  const body = saved.json() as { plans: Array<{ id: string; annualDiscountPercent: number; annualPriceLabel: string; annualBasePriceLabel: string }> };
  const pro = body.plans.find(plan => plan.id === "pro");
  assert.ok(pro);
  assert.equal(pro.annualDiscountPercent, 20);
  assert.equal(pro.annualBasePriceLabel.replace(/\u00a0/g, " "), "18 000 ₽", "база года — 12 месячных цен");
  assert.equal(pro.annualPriceLabel.replace(/\u00a0/g, " "), "14 400 ₽", "скидка за год считается от 12 месяцев");

  // Старая форма админки не знает поля: сохранение без него оставляет прежнюю скидку.
  const again = await app.inject({
    method: "POST",
    url: "/api/admin/plans",
    headers: { ...auth, "content-type": "application/json" },
    payload: payload(),
  });
  assert.equal(again.statusCode, 200);
  const kept = (again.json() as { plans: Array<{ id: string; annualDiscountPercent: number }> }).plans.find(plan => plan.id === "pro");
  assert.equal(kept?.annualDiscountPercent, 20);
});

test("точная сумма за год задаётся в админке, переживает старый клиент и сбрасывается нулём", async () => {
  const payload = (price?: number) => ({
    pro: { name: "Плюс", description: "Для регулярной разработки", priceRub: 1500, discountPercent: 0, annualDiscountPercent: 10, ...(price === undefined ? {} : { annualPriceRub: price }) },
    team: { name: "Премиум", description: "Для больших проектов", priceRub: 2500, discountPercent: 0 },
  });
  const saved = await app.inject({
    method: "POST",
    url: "/api/admin/plans",
    headers: { ...auth, "content-type": "application/json" },
    payload: payload(12_345),
  });
  assert.equal(saved.statusCode, 200);
  type PlanRow = { id: string; annualPriceRub: number; annualPriceLabel: string; annualBasePriceLabel: string };
  const pro = (saved.json() as { plans: PlanRow[] }).plans.find(plan => plan.id === "pro");
  assert.ok(pro);
  assert.equal(pro.annualPriceRub, 12_345);
  assert.equal(pro.annualPriceLabel.replace(/\u00a0/g, " "), "12 345 ₽", "сумма важнее скидки 10 %");
  assert.equal(pro.annualBasePriceLabel.replace(/\u00a0/g, " "), "18 000 ₽");

  // Старая форма без поля не сбрасывает точную сумму.
  const old = await app.inject({
    method: "POST",
    url: "/api/admin/plans",
    headers: { ...auth, "content-type": "application/json" },
    payload: payload(),
  });
  assert.equal(old.statusCode, 200);
  const kept = (old.json() as { plans: PlanRow[] }).plans.find(plan => plan.id === "pro");
  assert.equal(kept?.annualPriceRub, 12_345);
  assert.equal(kept?.annualPriceLabel.replace(/\u00a0/g, " "), "12 345 ₽");

  // Ноль сбрасывает точную сумму: год снова считается по скидке 10 %.
  const cleared = await app.inject({
    method: "POST",
    url: "/api/admin/plans",
    headers: { ...auth, "content-type": "application/json" },
    payload: payload(0),
  });
  assert.equal(cleared.statusCode, 200);
  const back = (cleared.json() as { plans: PlanRow[] }).plans.find(plan => plan.id === "pro");
  assert.equal(back?.annualPriceRub, 0);
  assert.equal(back?.annualPriceLabel.replace(/\u00a0/g, " "), "16 200 ₽", "18 000 ₽ минус 10 %");
});

test("сохранение тарифов с полным списком пунктов каталога проходит", async () => {
  type PlanRow = { id: string; name: string; description: string; features: string[]; priceRub: number; discountPercent: number };
  const before = await app.inject({ method: "GET", url: "/api/admin/plans", headers: auth });
  const plans = (before.json() as { plans: PlanRow[] }).plans;
  const pro = plans.find(plan => plan.id === "pro");
  const team = plans.find(plan => plan.id === "team");
  assert.ok(pro && team);
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/plans",
    headers: { ...auth, "content-type": "application/json" },
    payload: {
      pro: { name: pro.name, description: pro.description, features: pro.features, priceRub: pro.priceRub, discountPercent: pro.discountPercent },
      team: { name: team.name, description: team.description, features: team.features, priceRub: team.priceRub, discountPercent: team.discountPercent },
    },
  });
  assert.equal(response.statusCode, 200);
});

test("слишком длинный список пунктов отклоняется", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/plans",
    headers: { ...auth, "content-type": "application/json" },
    payload: {
      pro: { name: "Профи", description: "Для постоянной работы", features: Array.from({ length: 21 }, (_, index) => "Пункт " + index), priceRub: 1200, discountPercent: 0 },
      team: { name: "Студия", description: "Для нескольких продуктов", features: [], priceRub: 3000, discountPercent: 0 },
    },
  });
  assert.equal(response.statusCode, 400);
});
