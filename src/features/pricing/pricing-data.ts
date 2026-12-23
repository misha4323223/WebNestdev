/**
 * Данные публичной страницы «Тарифы» (`/pricing`).
 *
 * Один источник для страницы, SEO-карты (`routes.ts`), FAQPage JSON-LD и llms.txt.
 * Числа совпадают с каталогом `server/src/account/plans.ts`; актуальные цены
 * дополнительно подтягиваются с `/api/billing/plans`, если админка их меняла.
 */
export const PRICING_PATH = "/pricing";

export type PricingPlanId = "free" | "pro" | "team" | "enterprise";

export type PricingPlan = {
  id: PricingPlanId;
  name: string;
  tagline: string;
  priceRub: number;
  priceLabel: string;
  basePriceRub: number;
  basePriceLabel: string;
  discountPercent: number;
  annualPriceRub: number;
  annualPriceLabel: string;
  annualBasePriceRub: number;
  annualBasePriceLabel: string;
  annualDiscountPercent: number;
  recommended: boolean;
  ctaLabel: string;
  ctaHref: string;
  features: string[];
};

export function formatRub(value: number): string {
  return Math.round(value).toLocaleString("ru-RU") + " ₽";
}

function plan(input: Omit<PricingPlan, "priceLabel" | "basePriceLabel" | "annualPriceLabel" | "annualBasePriceLabel">): PricingPlan {
  return {
    ...input,
    priceLabel: formatRub(input.priceRub),
    basePriceLabel: formatRub(input.basePriceRub),
    annualPriceLabel: formatRub(input.annualPriceRub),
    annualBasePriceLabel: formatRub(input.annualBasePriceRub),
  };
}

export const PRICING_PLANS: PricingPlan[] = [
  plan({
    id: "free",
    name: "Старт",
    tagline: "Для первых проектов и знакомства с агентом",
    priceRub: 0,
    basePriceRub: 0,
    discountPercent: 0,
    annualPriceRub: 0,
    annualBasePriceRub: 0,
    annualDiscountPercent: 0,
    recommended: false,
    ctaLabel: "Начать бесплатно",
    ctaHref: "/register",
    features: [
      "3 проекта",
      "10 запусков агента в день",
      "5 изображений в день",
      "500 МБ хранилища",
      "Один статический сайт в публикации",
      "Импорт репозитория до 50 МБ",
      "Личный тариф: без компаний и отделов",
    ],
  }),
  plan({
    id: "pro",
    name: "Плюс",
    tagline: "Для регулярной разработки и запуска проектов",
    priceRub: 990,
    basePriceRub: 1_500,
    discountPercent: 34,
    annualPriceRub: 11_880,
    annualBasePriceRub: 11_880,
    annualDiscountPercent: 0,
    recommended: true,
    ctaLabel: "Выбрать «Плюс»",
    ctaHref: "/register",
    features: [
      "6 проектов",
      "8 000 кредитов на агента в месяц",
      "2 ГБ хранилища · база 128 МБ",
      "Serverless-функции и свой домен",
      "20 изображений в день · до 5 функций",
      "Импорт репозитория до 600 МБ",
      "Git: подключение и отправка коммитов",
      "Своя модель агента по OpenAI API",
    ],
  }),
  plan({
    id: "team",
    name: "Премиум",
    tagline: "Командный тариф: компания до 5 мест, общие проекты и кредиты",
    priceRub: 2_000,
    basePriceRub: 2_500,
    discountPercent: 20,
    annualPriceRub: 24_000,
    annualBasePriceRub: 24_000,
    annualDiscountPercent: 0,
    recommended: false,
    ctaLabel: "Выбрать «Премиум»",
    ctaHref: "/register",
    features: [
      "Компания до 5 мест: роли и приглашения",
      "9 проектов",
      "16 000 кредитов на агента в месяц",
      "10 ГБ хранилища · база 1 ГБ",
      "До 25 функций на сайт",
      "Терминал и контейнерный предпросмотр",
      "Фоновые задания после ответа",
      "Импорт репозитория до 1 ГБ",
    ],
  }),
  plan({
    id: "enterprise",
    name: "Бизнес",
    tagline: "Для компаний без ограничения мест — доступ по почте и оплата по счёту",
    priceRub: 4_990,
    basePriceRub: 4_990,
    discountPercent: 0,
    annualPriceRub: 49_900,
    annualBasePriceRub: 59_880,
    annualDiscountPercent: 0,
    recommended: false,
    ctaLabel: "Войти в «Бизнес»",
    ctaHref: "/enterprise",
    features: [
      "Компании и отделы без ограничения мест",
      "Журнал аудита действий",
      "Приоритетная поддержка",
      "32 000 кредитов на агента в месяц",
      "50 ГБ хранилища · база 5 ГБ",
      "50 изображений в день · до 15 функций",
      "6 проектов · импорт до 2 ГБ",
    ],
  }),
];

/** Экономия годовой оплаты в процентах к двенадцати месячным платежам. */
export function annualSavingsPercent(plan: Pick<PricingPlan, "annualPriceRub" | "annualBasePriceRub">): number {
  if (plan.annualPriceRub <= 0 || plan.annualBasePriceRub <= plan.annualPriceRub) return 0;
  return Math.round((1 - plan.annualPriceRub / plan.annualBasePriceRub) * 100);
}

export type PricingComparisonValue = string | boolean;

export type PricingComparisonRow = {
  label: string;
  values: [PricingComparisonValue, PricingComparisonValue, PricingComparisonValue, PricingComparisonValue];
};

export type PricingComparisonGroup = {
  title: string;
  rows: PricingComparisonRow[];
};

/** Порядок колонок совпадает с порядком тарифов: Старт, Плюс, Премиум, Бизнес. */
export const PRICING_COMPARISON: PricingComparisonGroup[] = [
  {
    title: "Проекты и лимиты",
    rows: [
      { label: "Проекты", values: ["3", "6", "9", "6"] },
      { label: "Кредиты на агента в месяц", values: ["—", "8 000", "16 000", "32 000"] },
      { label: "Хранилище", values: ["500 МБ", "2 ГБ", "10 ГБ", "50 ГБ"] },
      { label: "База данных", values: ["—", "128 МБ", "1 ГБ", "5 ГБ"] },
      { label: "Функций на сайт", values: ["—", "5", "25", "15"] },
      { label: "Изображений в день", values: ["5", "20", "20", "50"] },
      { label: "Импорт репозитория", values: ["50 МБ", "600 МБ", "1 ГБ", "2 ГБ"] },
      { label: "Свой домен", values: [false, true, true, true] },
    ],
  },
  {
    title: "ИИ и разработка",
    rows: [
      { label: "Запусков агента в день", values: ["10", "Без лимита", "Без лимита", "Без лимита"] },
      { label: "Своя модель агента (OpenAI API)", values: [false, true, true, true] },
      { label: "Git: отправка коммитов", values: [false, true, true, true] },
      { label: "Терминал и контейнерный предпросмотр", values: [false, false, true, true] },
      { label: "Фоновые задания после ответа", values: [false, false, true, true] },
      { label: "Скачивание проекта ZIP", values: [false, true, true, true] },
    ],
  },
  {
    title: "Компания и команда",
    rows: [
      { label: "Компании и отделы", values: [false, false, "До 5 мест", "Без ограничения мест"] },
      { label: "Роли и приглашения сотрудников", values: [false, false, true, true] },
      { label: "Общие проекты и кредиты компании", values: [false, false, true, true] },
      { label: "Журнал аудита", values: [false, false, false, true] },
      { label: "Приоритетная поддержка", values: [false, false, false, true] },
    ],
  },
  {
    title: "Оплата и доступ",
    rows: [
      { label: "Оплата картой или через СБП", values: [true, true, true, false] },
      { label: "Оплата по счёту для компании", values: [false, false, true, true] },
      { label: "Пробный период компании 14 дней", values: [false, false, true, true] },
      { label: "Вход в «Бизнес» по ссылке из письма", values: [false, false, false, "После согласования"] },
    ],
  },
];

export const PRICING_FAQ: { question: string; answer: string }[] = [
  {
    question: "Чем отличаются тарифы NestDev?",
    answer:
      "«Старт» бесплатный: 3 проекта, 10 запусков агента в день и 500 МБ хранилища. «Плюс» добавляет 8 000 кредитов в месяц, 6 проектов, 2 ГБ хранилища, serverless-функции и свой домен. «Премиум» — командный тариф с компанией до 5 мест и 16 000 кредитов. «Бизнес» открывает компании без ограничения мест, журнал аудита, приоритетную поддержку и 32 000 кредитов в месяц.",
  },
  {
    question: "Что такое кредиты и как они расходуются?",
    answer:
      "Кредиты — единый лимит расхода на ИИ-агента, генерацию изображений и видео. Они списываются по факту работы: чем сложнее модель и задача, тем больше кредитов. Месячный пул тарифа обновляется каждый месяц, а докупленные кредиты не сгорают.",
  },
  {
    question: "Можно ли перейти на другой тариф?",
    answer:
      "Да. Личный тариф меняется в разделе «Оплата и тарифы»: выберите новый тариф и оплатите картой или через СБП. Для компаний тариф выбирается в «Компании и отделы» → «Оплата и тариф» и оплачивается по счёту; он подключается после подтверждения оплаты.",
  },
  {
    question: "Как получить и оплатить «Бизнес»?",
    answer:
      "После согласования мы отправляем на почту доступ со ссылкой. Доступ не привязывает тариф: войдите по ссылке, создайте компанию, откройте «Оплата и тариф», выберите «Бизнес» и выставьте счёт. После оплаты тариф компании подключится автоматически.",
  },
  {
    question: "Что входит в компанию на «Премиуме» и «Бизнесе»?",
    answer:
      "Компания объединяет сотрудников, роли, общие проекты, кредиты и счета. На «Премиуме» доступно до 5 мест, на «Бизнесе» число мест не ограничено, добавлены журнал аудита и приоритетная поддержка. Новая компания получает 14-дневный пробный доступ.",
  },
];
