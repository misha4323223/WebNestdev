import test from "node:test";
import assert from "node:assert/strict";
import { planAdminList, planPriceRub, publicPlans } from "./robokassa.js";
import { PLAN_CATALOG } from "../account/plans.js";
import { PLAN_FEATURES_LIMIT } from "./plan-settings.js";

const MANAGED = ["PLAN_SETTINGS", "ROBOKASSA_PRICE_PRO", "ROBOKASSA_PRICE_TEAM"] as const;

function withSettings<T>(settings: unknown, run: () => T): T {
  return withRawSettings(settings === undefined ? undefined : JSON.stringify(settings), run);
}

function withRawSettings<T>(raw: string | undefined, run: () => T): T {
  const previous = new Map(MANAGED.map(name => [name, process.env[name]]));
  try {
    for (const name of MANAGED) delete process.env[name];
    if (raw !== undefined) process.env.PLAN_SETTINGS = raw;
    return run();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("admin plan settings change the name, features, description and discounted price", () => {
  withSettings({
    version: 1,
    plans: {
      pro: { name: "Профи", description: "Для постоянной работы", features: ["6 проектов", "Свой домен на каждый сайт"], priceRub: 1000, discountPercent: 20 },
      team: { name: "Студия", description: "Для нескольких продуктов", priceRub: 3000, discountPercent: 0 },
    },
  }, () => {
    const plans = publicPlans();
    const pro = plans.find(plan => plan.id === "pro");
    const team = plans.find(plan => plan.id === "team");
    assert.ok(pro && team);
    assert.equal(pro.name, "Профи");
    assert.equal(pro.description, "Для постоянной работы");
    assert.deepEqual(pro.features, ["Личный тариф: без компаний и отделов", "6 проектов", "Свой домен на каждый сайт", "База данных 128 МБ", "20 изображений в день · 10 кредитов за изображение", "Видео: ролик 5 секунд — 130 кредитов", "До 5 функций на сайт", "Импорт репозитория до 600 МБ", "Git-репозитории: подключение и отправка коммитов", "Скачивание проекта одним кликом", "Своя модель агента по OpenAI-совместимому API"]);
    assert.equal(pro.priceRub, 800);
    assert.equal(pro.basePriceRub, 1000);
    assert.equal(pro.priceLabel, "800 ₽");
    assert.equal(pro.basePriceLabel.replace(/\u00a0/g, " "), "1 000 ₽");
    assert.equal(pro.discountPercent, 20);
    assert.equal(team.priceRub, 3000);
    assert.equal(team.discountPercent, 0);

    const admin = planAdminList();
    assert.deepEqual(admin.map(plan => plan.id), ["pro", "team", "enterprise"]);
    assert.equal(admin[0].priceRub, 1000, "форма редактирует базовую цену, а не итоговую");
    assert.equal(admin[0].priceLabel, "800 ₽");
    assert.deepEqual(admin[0].features, ["Личный тариф: без компаний и отделов", "6 проектов", "Свой домен на каждый сайт", "База данных 128 МБ", "20 изображений в день · 10 кредитов за изображение", "Видео: ролик 5 секунд — 130 кредитов", "До 5 функций на сайт", "Импорт репозитория до 600 МБ", "Git-репозитории: подключение и отправка коммитов", "Скачивание проекта одним кликом", "Своя модель агента по OpenAI-совместимому API"]);
    assert.deepEqual(admin[1].features, [...PLAN_CATALOG.team.features], "без override остаётся каталог");
  });
});

test("the catalog defaults show current promo prices and the current credit pools", () => {
  withSettings(undefined, () => {
    const plans = publicPlans();
    const pro = plans.find(plan => plan.id === "pro");
    const team = plans.find(plan => plan.id === "team");
    assert.ok(pro && team);
    assert.equal(pro.basePriceRub, 1_500);
    assert.equal(pro.discountPercent, 34);
    assert.equal(pro.priceRub, 990);
    assert.equal(pro.priceLabel.replace(/\u00a0/g, " "), "990 ₽");
    assert.equal(pro.basePriceLabel.replace(/\u00a0/g, " "), "1 500 ₽");
    assert.ok(pro.features.includes("8 000 кредитов на агента в месяц"));
    assert.equal(team.basePriceRub, 2_500);
    assert.equal(team.discountPercent, 20);
    assert.equal(team.priceRub, 2_000);
    assert.equal(team.priceLabel.replace(/\u00a0/g, " "), "2 000 ₽");
    assert.equal(team.basePriceLabel.replace(/\u00a0/g, " "), "2 500 ₽");
    assert.ok(team.features.includes("16 000 кредитов на агента в месяц"));
    assert.equal(team.limits.agentCreditsPerMonth, 16_000);
    assert.ok(!PLAN_CATALOG.free.features.some(feature => /модель агента/i.test(feature)), "на «Старте» нет своей модели агента");
    assert.ok(pro.features.includes("База данных 128 МБ"));
    assert.ok(team.features.includes("База данных 1 ГБ"));
  });
});

test("legacy saved credit strings with «на агента» migrate to 8 000/16 000 and the new model wording", () => {
  withSettings({
    version: 1,
    plans: {
      pro: { features: ["5 000 кредитов на агента в месяц", "Свой AI-провайдер по OpenAI-совместимому API"] },
      team: { features: ["10 000 кредитов на агента в месяц", "Свой AI-провайдер по OpenAI-совместимому API"] },
    },
  }, () => {
    const plans = publicPlans();
    const pro = plans.find(plan => plan.id === "pro");
    const team = plans.find(plan => plan.id === "team");
    assert.ok(pro && team);
    assert.ok(pro.features.includes("8 000 кредитов на агента в месяц"));
    assert.ok(!pro.features.some(feature => feature.startsWith("5 000 ")));
    assert.ok(team.features.includes("16 000 кредитов на агента в месяц"));
    assert.ok(!team.features.some(feature => feature.startsWith("10 000 ")));
    assert.ok(pro.features.includes("Своя модель агента по OpenAI-совместимому API"));
    assert.ok(team.features.includes("Своя модель агента по OpenAI-совместимому API"));
    assert.ok(!planAdminList().some(plan => plan.features.some(feature => /провайдер/i.test(feature))));
  });
});

test("годовая оплата по умолчанию идёт без скидки и берёт 12 месячных цен", () => {
  withSettings(undefined, () => {
    const pro = publicPlans().find(plan => plan.id === "pro");
    const team = publicPlans().find(plan => plan.id === "team");
    assert.ok(pro && team);
    assert.equal(pro.annualDiscountPercent, 0);
    assert.equal(pro.annualPriceRub, 990 * 12);
    assert.equal(pro.annualBasePriceRub, 990 * 12);
    assert.equal(pro.annualCredits, 8_000 * 12);
    assert.equal(team.annualDiscountPercent, 0);
    assert.equal(team.annualPriceRub, 2_000 * 12);
    assert.equal(team.annualCredits, 16_000 * 12);
  });
});

test("каталог хранит скидку за год как настройку, а не как часть цены", () => {
  withSettings({
    version: 1,
    plans: {
      pro: { priceRub: 1500, discountPercent: 0, annualDiscountPercent: 25 },
      team: { priceRub: 2500, discountPercent: 0 },
    },
  }, () => {
    const pro = publicPlans().find(plan => plan.id === "pro");
    const team = publicPlans().find(plan => plan.id === "team");
    assert.ok(pro && team);
    assert.equal(pro.priceRub, 1500);
    assert.equal(pro.annualDiscountPercent, 25);
    assert.equal(pro.annualPriceRub, 13_500, "18 000 ₽ минус 25 %");
    assert.equal(team.annualDiscountPercent, 0, "без настройки скидки за год нет");
    assert.equal(team.annualPriceRub, 30_000);
  });
});

test("точная сумма за год важнее скидки", () => {
  withSettings({
    version: 1,
    plans: {
      pro: { priceRub: 1500, discountPercent: 0, annualDiscountPercent: 25, annualPriceRub: 12_345 },
      team: { priceRub: 2500, discountPercent: 0, annualPriceRub: 20_000 },
    },
  }, () => {
    const pro = publicPlans().find(plan => plan.id === "pro");
    const team = publicPlans().find(plan => plan.id === "team");
    assert.ok(pro && team);
    assert.equal(pro.annualPriceRub, 12_345, "сумма из админки, а не 18 000 минус 25 %");
    assert.equal(pro.annualPriceLabel.replace(/\u00a0/g, " "), "12 345 ₽");
    assert.equal(pro.annualBasePriceRub, 18_000, "зачёркнутая база остаётся 12 месячных цен");
    assert.equal(team.annualPriceRub, 20_000, "без скидки действует точная сумма");
    assert.equal(planAdminList()[0].annualPriceRub, 12_345, "админка видит заданную сумму");
    assert.equal(planAdminList()[1].annualDiscountPercent, 0);
  });
});

test("legacy default prices are upgraded to the current base price and promo", () => {
  withSettings({
    version: 1,
    plans: {
      pro: { priceRub: 990, discountPercent: 0 },
      team: { priceRub: 2_990, discountPercent: 0 },
    },
  }, () => {
    const plans = publicPlans();
    const pro = plans.find(plan => plan.id === "pro");
    const team = plans.find(plan => plan.id === "team");
    assert.ok(pro && team);
    assert.equal(pro.basePriceRub, 1_500);
    assert.equal(pro.discountPercent, 34);
    assert.equal(pro.priceRub, 990);
    assert.equal(team.basePriceRub, 2_500);
    assert.equal(team.discountPercent, 20);
    assert.equal(team.priceRub, 2_000);
  });
});

/**
 * На проде PLAN_SETTINGS уже содержал старые пункты про токены, дневные запуски, браузерные
 * проверки и поддержку. Они не должны перекрывать новый каталог: иначе витрина и мобильная
 * админка показывают старые лимиты после выкатки. Кастомный пункт при этом не теряется.
 */
test("legacy token and daily-run features are modernized on read", () => {
  withSettings({
    version: 1,
    plans: {
      pro: { features: [
        "15 проектов",
        "50 млн токенов агента в месяц",
        "Без дневного лимита запусков",
        "100 запусков агента в день",
        "50 браузерных проверок в день",
        "10 ГБ хранилища",
        "Импорт репозиториев без лимита",
        "Все интеграции без ограничений",
        "Поддержка в рабочий день",
        "Свой домен",
      ] },
      team: { features: [
        "50 проектов",
        "250 млн токенов агента в месяц",
        "Без дневного лимита запусков",
        "500 запусков агента в день",
        "250 браузерных проверок в день",
        "50 ГБ хранилища",
        "Все возможности «Плюса»",
        "Приоритетная поддержка",
      ] },
    },
  }, () => {
    const plans = publicPlans();
    const pro = plans.find(plan => plan.id === "pro");
    const team = plans.find(plan => plan.id === "team");
    assert.ok(pro && team);
    // Сохранённый override заменяет каталог: новые пункты каталога сами в него не добавляются.
    assert.deepEqual(pro.features, [
      "Личный тариф: без компаний и отделов",
      "6 проектов",
      "8 000 кредитов на агента в месяц",
      "2 ГБ хранилища",
      "Импорт репозитория до 600 МБ",
      "Без ограничения числа подключений: облака, домены, сервисы, базы, S3 и Git",
      "Свой домен на каждый сайт",
      "База данных 128 МБ",
      "20 изображений в день · 10 кредитов за изображение",
      "Видео: ролик 5 секунд — 130 кредитов",
      "До 5 функций на сайт",
      "Git-репозитории: подключение и отправка коммитов",
      "Скачивание проекта одним кликом",
      "Своя модель агента по OpenAI-совместимому API",
    ]);
    assert.deepEqual([...team.features].sort(), [...PLAN_CATALOG.team.features].sort());
    assert.ok(
      PLAN_CATALOG.pro.features.includes("Git-репозитории: подключение и отправка коммитов"),
      "каталог рекламирует отправку коммитов на платном тарифе",
    );
    assert.ok(pro.features.includes("6 проектов"));
    assert.ok(pro.features.includes("8 000 кредитов на агента в месяц"));
    assert.ok(!pro.features.some(feature => /без дневного лимита|браузерн|поддержк/i.test(feature)));
    assert.ok(!pro.features.some(feature => feature.includes("100 запусков")));
    assert.ok(team.features.includes("9 проектов"));
    assert.deepEqual(planAdminList()[0].features, [
      "Личный тариф: без компаний и отделов",
      "6 проектов",
      "8 000 кредитов на агента в месяц",
      "2 ГБ хранилища",
      "Импорт репозитория до 600 МБ",
      "Без ограничения числа подключений: облака, домены, сервисы, базы, S3 и Git",
      "Свой домен на каждый сайт",
      "База данных 128 МБ",
      "20 изображений в день · 10 кредитов за изображение",
      "Видео: ролик 5 секунд — 130 кредитов",
      "До 5 функций на сайт",
      "Git-репозитории: подключение и отправка коммитов",
      "Скачивание проекта одним кликом",
      "Своя модель агента по OpenAI-совместимому API",
    ]);
  });
});

test("a broken or incomplete plan setting falls back to the catalog instead of breaking checkout", () => {
  withSettings(undefined, () => {
    assert.equal(planPriceRub("pro"), 990);
  });
  withSettings({ plans: { pro: { name: " ", priceRub: -1, discountPercent: 200 } } }, () => {
    const pro = publicPlans().find(plan => plan.id === "pro");
    assert.ok(pro);
    assert.equal(pro.name, "Плюс");
    assert.equal(pro.description, "Личный тариф для тех, кто собирает и выпускает проекты постоянно.");
    assert.equal(pro.priceRub, 990);
    assert.deepEqual(pro.features, [...PLAN_CATALOG.pro.features]);
  });
  withSettings({ plans: { pro: { features: "не массив" } } }, () => {
    const pro = publicPlans().find(plan => plan.id === "pro");
    assert.ok(pro);
    assert.deepEqual(pro.features, [...PLAN_CATALOG.pro.features]);
  });
});

test("features are trimmed, capped and never turn the showcase into an error", () => {
  withSettings({
    version: 1,
    plans: {
      pro: {
        name: "Профи",
        description: "Для постоянной работы",
        features: ["  Свой домен  ", "", "   ", "x".repeat(100), ...Array.from({ length: 25 }, (_, index) => "Пункт " + index)],
        priceRub: 1000,
        discountPercent: 0,
      },
    },
  }, () => {
    const pro = publicPlans().find(plan => plan.id === "pro");
    assert.ok(pro);
    assert.equal(pro.features.length, PLAN_FEATURES_LIMIT + 9, "список обрезан до предела, затем добавлены главный и обязательные пункты");
    assert.equal(pro.features[0], "Личный тариф: без компаний и отделов");
    assert.equal(pro.features[1], "Свой домен на каждый сайт");
    assert.equal(pro.features[2], "x".repeat(80));
    const free = publicPlans().find(plan => plan.id === "free");
    assert.deepEqual(free?.features, [...PLAN_CATALOG.free.features], "бесплатный тариф всегда из каталога");
  });
});

test("карточки всех тарифов начинаются с роли тарифа: личный или командный", () => {
  withSettings(undefined, () => {
    const plans = publicPlans();
    const free = plans.find(plan => plan.id === "free");
    const pro = plans.find(plan => plan.id === "pro");
    const team = plans.find(plan => plan.id === "team");
    const enterprise = plans.find(plan => plan.id === "enterprise");
    assert.ok(free && pro && team && enterprise);
    assert.ok(free.features.includes("Личный тариф: без компаний и отделов"));
    assert.equal(pro.features[0], "Личный тариф: без компаний и отделов");
    assert.equal(team.features[0], "Компания до 5 мест: общие проекты, кредиты, приглашения и роли");
    assert.deepEqual(enterprise.features.slice(0, 4), [
      "Компании и отделы без ограничения мест: общие проекты, роли и приглашения",
      "SSO-вход для сотрудников",
      "Журнал аудита действий",
      "Приоритетная поддержка",
    ]);
    assert.equal(enterprise.features[4], "32 000 кредитов на агента в месяц");
    assert.equal(enterprise.features[5], "50 ГБ хранилища");
  });
  // Сохранённый в админке список не прячет роль тарифа из первых строк карточки.
  withSettings({
    version: 1,
    plans: {
      pro: { features: ["6 проектов", "Свой домен на каждый сайт"] },
      team: { features: ["9 проектов", "16 000 кредитов на агента в месяц"] },
      enterprise: { features: ["32 000 кредитов на агента в месяц", "50 ГБ хранилища"] },
    },
  }, () => {
    const plans = publicPlans();
    assert.equal(plans.find(plan => plan.id === "pro")?.features[0], "Личный тариф: без компаний и отделов");
    assert.equal(plans.find(plan => plan.id === "team")?.features[0], "Компания до 5 мест: общие проекты, кредиты, приглашения и роли");
    assert.equal(plans.find(plan => plan.id === "enterprise")?.features[0], "Компании и отделы без ограничения мест: общие проекты, роли и приглашения");
  });
});

test("broken PLAN_SETTINGS JSON keeps the catalog instead of returning 500", () => {
  withRawSettings("{ broken json", () => {
    const pro = publicPlans().find(plan => plan.id === "pro");
    assert.ok(pro);
    assert.equal(pro.name, "Плюс");
    assert.deepEqual(pro.features, [...PLAN_CATALOG.pro.features]);
  });
});
