import { z } from "zod";
import { PLAN_CATALOG, type PlanId } from "../account/plans.js";
import { getPlatformEnv, savePlatformEnv } from "../platform/platform-env.js";

/**
 * Настройки витрины тарифов, которые владелец меняет без выкатки: название, описание, пункты,
 * базовая цена и скидка. Значения живут в том же шифрованном хранилище, что ключи платформы,
 * но отдельным ключом `PLAN_SETTINGS`: это не секрет, а конфигурация, и её не нужно
 * подмешивать в формы паролей.
 *
 * Цена в настройках — базовая, до скидки. Итоговую считает robokassa.ts: так витрина,
 * счёт и чек всегда говорят одну и ту же сумму, а перечёркнутая цена остаётся честной.
 */
export const PLAN_SETTINGS_ENV = "PLAN_SETTINGS";
/** Предел пунктов карточки: в каталоге до 18 пунктов, запас оставлен для ручных правок. */
export const PLAN_FEATURES_LIMIT = 20;

/** Платные тарифы витрины: «Плюс», «Премиум» и «Бизнес». */
export type PaidPlanId = Exclude<PlanId, "free">;
export type PlanSettingsValues = {
  name: string;
  description: string;
  /** Пункты карточки тарифа; пустой список означает «взять каталог». */
  features: string[];
  /** Базовая цена в рублях до скидки. */
  priceRub: number;
  /** Скидка в процентах: 0 — без скидки, 90 — максимальная. */
  discountPercent: number;
  /**
   * Скидка на годовую оплату в процентах: считается от 12 месячных цен после скидки тарифа.
   * `undefined` — значение не прислали, действует сохранённое (по умолчанию 0, без скидки).
   */
  annualDiscountPercent?: number;
  /**
   * Точная цена года в рублях. Если задана, она важнее годовой скидки: админка может поставить
   * конкретную сумму. `undefined` — поле не прислали (сохраняется прежнее значение), `0` —
   * сбросить сумму и снова считать год по скидке.
   */
  annualPriceRub?: number;
};
export type PlanOverrides = Partial<PlanSettingsValues>;

type StoredPlanSettings = {
  version: 1;
  plans: Partial<Record<PaidPlanId, PlanOverrides>>;
};

const planFieldSchema = z.object({
  name: z.string().trim().min(1, "Название не может быть пустым").max(48, "Название — до 48 символов"),
  description: z.string().trim().min(1, "Описание не может быть пустым").max(180, "Описание — до 180 символов"),
  features: z.array(z.string().trim().min(1, "Пункт не может быть пустым").max(80, "Пункт — до 80 символов"))
    .max(PLAN_FEATURES_LIMIT, "Не больше " + PLAN_FEATURES_LIMIT + " пунктов")
    .default([]),
  priceRub: z.coerce.number().int("Цена — целое число рублей").min(1, "Цена должна быть больше нуля").max(10_000_000, "Слишком большая цена"),
  discountPercent: z.coerce.number().int("Скидка — целое число процентов").min(0, "Скидка не может быть отрицательной").max(90, "Скидка — не больше 90%").default(0),
  // Необязательное поле: старый клиент админки его не присылает, и это не значит «сбросить в 0».
  annualDiscountPercent: z.coerce.number().int("Скидка за год — целое число процентов")
    .min(0, "Скидка за год не может быть отрицательной")
    .max(90, "Скидка за год — не больше 90%")
    .optional(),
  // Точная сумма за год в рублях: 0 — не задана (год считается по скидке).
  annualPriceRub: z.coerce.number().int("Годовая цена — целое число рублей")
    .min(0, "Годовая цена не может быть отрицательной")
    .max(100_000_000, "Слишком большая годовая цена")
    .optional(),
});

/**
 * Набор значений из админки: «Плюс» и «Премиум» обязательны, «Бизнес» необязателен —
 * старый клиент админки его не присылает, и сохранённые настройки не должны теряться.
 */
export const planSettingsSchema = z.object({
  pro: planFieldSchema,
  team: planFieldSchema,
  enterprise: planFieldSchema.optional(),
});
export type PlanSettingsInput = z.infer<typeof planSettingsSchema>;

function emptySettings(): StoredPlanSettings {
  return { version: 1, plans: {} };
}

function optionalText(value: unknown, max: number) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text.slice(0, max) : undefined;
}

function optionalPrice(value: unknown) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 && number <= 10_000_000 ? number : undefined;
}

function optionalDiscount(value: unknown) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= 90 ? number : undefined;
}

/** Скидка за год: 0 — без скидки, 90 — максимум, как у месячной. */
function optionalAnnualDiscount(value: unknown) {
  return optionalDiscount(value);
}

/** Точная цена года: только положительное целое число рублей, иначе настройки нет. */
function optionalAnnualPrice(value: unknown) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 && number <= 100_000_000 ? number : undefined;
}

/** Испорченный JSON не должен отдавать на витрину не-строки или сотни пунктов. */
function optionalFeatures(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((item): item is string => typeof item === "string")
    .map(item => item.trim())
    .filter(Boolean)
    .slice(0, PLAN_FEATURES_LIMIT)
    .map(item => item.slice(0, 80));
}

/** Старые названия тарифа в сохранённых настройках: не должны перекрывать новое имя каталога. */
const LEGACY_PLAN_NAMES: Partial<Record<PaidPlanId, string[]>> = { enterprise: ["Интерпрайз", "Enterprise"] };

function currentPlanName(plan: PaidPlanId, value: string | undefined) {
  if (!value) return undefined;
  return LEGACY_PLAN_NAMES[plan]?.includes(value) ? undefined : value;
}

/** Старые цены каталога до текущей акции: их больше не показываем как ручную настройку. */
const LEGACY_DEFAULT_PRICES: Record<PaidPlanId, number> = { pro: 990, team: 2_990, enterprise: 4_990 };

/** Даже ручная правка JSON в хранилище не должна отдавать на витрину мусор. */
function normalizeEntry(value: unknown, plan: PaidPlanId): PlanOverrides {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const features = optionalFeatures(raw.features);
  const price = optionalPrice(raw.priceRub);
  const discount = optionalDiscount(raw.discountPercent);
  const annualDiscount = optionalAnnualDiscount(raw.annualDiscountPercent);
  const annualPrice = optionalAnnualPrice(raw.annualPriceRub);
  // Старая настройка 990/2 990 без скидки — это прежняя цена каталога, а не осознанный отказ
  // от акции. Убираем её, чтобы ниже подставились новые базовая цена и процент скидки.
  const legacyDefault = price === LEGACY_DEFAULT_PRICES[plan] && (discount === undefined || discount === 0);
  return {
    ...(currentPlanName(plan, optionalText(raw.name, 48)) ? { name: currentPlanName(plan, optionalText(raw.name, 48)) } : {}),
    ...(optionalText(raw.description, 180) ? { description: optionalText(raw.description, 180) } : {}),
    ...(features ? { features } : {}),
    ...(price && !legacyDefault ? { priceRub: price } : {}),
    ...(discount !== undefined && !legacyDefault ? { discountPercent: discount } : {}),
    ...(annualDiscount !== undefined ? { annualDiscountPercent: annualDiscount } : {}),
    ...(annualPrice !== undefined ? { annualPriceRub: annualPrice } : {}),
  };
}

let cachedRaw: string | null | undefined;
let cached: StoredPlanSettings = emptySettings();

/**
 * JSON читается один раз на изменение строки: цены и названия спрашивают витрина, счёт,
 * письма и админка, и разбирать файл на каждый запрос незачем.
 */
function readSettings(): StoredPlanSettings {
  const raw = (getPlatformEnv(PLAN_SETTINGS_ENV) ?? "").trim();
  if (raw === cachedRaw) return cached;
  cachedRaw = raw;
  if (!raw) {
    cached = emptySettings();
    return cached;
  }
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; plans?: Record<string, unknown> };
    cached = {
      version: 1,
      plans: {
        pro: normalizeEntry(parsed.plans?.pro, "pro"),
        team: normalizeEntry(parsed.plans?.team, "team"),
        enterprise: normalizeEntry(parsed.plans?.enterprise, "enterprise"),
      },
    };
  } catch {
    // Испорченное значение не должно ронять оплату: работает каталог по умолчанию.
    cached = emptySettings();
  }
  return cached;
}

export function planOverride(plan: PlanId): PlanOverrides {
  if (plan === "free") return {};
  return readSettings().plans[plan] ?? {};
}

export function planDisplayName(plan: PlanId): string {
  return planOverride(plan).name ?? PLAN_CATALOG[plan].name;
}

export function planDisplayDescription(plan: PlanId): string {
  return planOverride(plan).description ?? PLAN_CATALOG[plan].description;
}

/**
 * Пункты, которые сохранились в PLAN_SETTINGS до перехода на кредиты и новые лимиты проектов.
 * Старый текст продолжает перекрывать каталог на уже настроенных стендах, поэтому при чтении
 * заменяем известные устаревшие строки. Это именно миграция сохранённых значений, а не запрет
 * на редактирование: остальные пункты админки остаются как есть.
 */
const LEGACY_FEATURE_REPLACEMENTS: Record<PaidPlanId, Record<string, string>> = {
  pro: {
    "50 млн токенов агента в месяц": "8 000 кредитов на агента в месяц",
    "5 000 кредитов агента в месяц": "8 000 кредитов на агента в месяц",
    "5 000 кредитов на агента в месяц": "8 000 кредитов на агента в месяц",
    // Пул «Плюса» вырос с 7 000 до 8 000: сохранённая строка не должна обещать старое число.
    "7 000 кредитов на агента в месяц": "8 000 кредитов на агента в месяц",
    "15 проектов": "6 проектов",
    "9 проектов": "6 проектов",
    "Статические сайты и serverless-функции на своём хосте": "Статические сайты и serverless-функции в публикации NestDev",
    // Промежуточная формулировка уже была сохранена на стендах: её тоже переводим на новую.
    "Статические сайты и serverless-функции на хостинге NestDev": "Статические сайты и serverless-функции в публикации NestDev",
    "Статические сайты и serverless-функции в NestDev Cloud": "Статические сайты и serverless-функции в публикации NestDev",
    "Встроенная PostgreSQL 128 МБ": "База данных 128 МБ",
    "10 ГБ хранилища": "2 ГБ хранилища",
    "Импорт репозиториев без лимита": "Импорт репозитория до 600 МБ",
    "Импорт репозитория до 250 МБ": "Импорт репозитория до 600 МБ",
    "Импорт репозитория до 500 МБ": "Импорт репозитория до 600 МБ",
    "Свой домен": "Свой домен на каждый сайт",
    "Отправка коммитов в GitHub, GitLab, GitVerse и SourceCraft": "Git-репозитории: подключение и отправка коммитов",
    "Все интеграции без ограничений": "Без ограничения числа подключений: облака, домены, сервисы, базы, S3 и Git",
    // Изображения на платных тарифах стоят кредиты: сохранённая строка без цены вводила бы в заблуждение.
    "20 изображений в день": "20 изображений в день · 10 кредитов за изображение",
    "Свой AI-провайдер по OpenAI-совместимому API": "Своя модель агента по OpenAI-совместимому API",
  },
  team: {
    "250 млн токенов агента в месяц": "16 000 кредитов на агента в месяц",
    "25 000 кредитов агента в месяц": "16 000 кредитов на агента в месяц",
    "10 000 кредитов агента в месяц": "16 000 кредитов на агента в месяц",
    "10 000 кредитов на агента в месяц": "16 000 кредитов на агента в месяц",
    // Пул «Премиума» вырос с 12 000 до 16 000: сохранённая строка не должна обещать старое число.
    "12 000 кредитов на агента в месяц": "16 000 кредитов на агента в месяц",
    "25 000 кредитов на агента в месяц": "16 000 кредитов на агента в месяц",
    "50 проектов": "9 проектов",
    "15 проектов": "9 проектов",
    "50 ГБ хранилища": "10 ГБ хранилища",
    "Встроенная PostgreSQL 1 ГБ": "База данных 1 ГБ",
    "Импорт репозиториев любого размера": "Импорт репозитория до 1 ГБ",
    "Импорт репозиториев без лимита": "Импорт репозитория до 1 ГБ",
    "Импорт репозитория до 500 МБ": "Импорт репозитория до 1 ГБ",
    "Импорт репозитория до 600 МБ": "Импорт репозитория до 1 ГБ",
    "Все возможности «Плюса»": "Статика + serverless-функции; контейнерные проекты — только в предпросмотре",
    "Компания до 5 мест: общие кредиты, приглашения, роли": "Компания до 5 мест: общие проекты, кредиты, приглашения и роли",
    "Все интеграции без ограничений": "Свой домен, Git и интеграции без ограничений",
    "Свой домен": "Свой домен, Git и интеграции без ограничений",
    "Отправка коммитов в GitHub, GitLab, GitVerse и SourceCraft": "Свой домен, Git и интеграции без ограничений",
    "20 изображений в день": "20 изображений в день · 10 кредитов за изображение",
    "Свой AI-провайдер по OpenAI-совместимому API": "Своя модель агента по OpenAI-совместимому API",
  },
  enterprise: {},
};

/**
 * Эти обещания больше не принадлежат тарифам: запуски на платных тарифах ограничены кредитами,
 * браузерная проверка — отдельный режим запуска, а поддержка не входит в карточку тарифа.
 * Фильтр нужен и для старых сохранённых пунктов, и для пунктов, добавленных вручную в админке.
 */
const RETIRED_FEATURE = /без дневного лимита|браузерн[\wа-яё]*\s+провер|поддержк|\d+\s+запусков агента в (?:день|неделю)/iu;

/** Новые возможности, которые должны появиться в уже сохранённой карточке тарифа. */
const REQUIRED_FEATURES: Partial<Record<PaidPlanId, string[]>> = {
  pro: [
    "База данных 128 МБ",
    "20 изображений в день · 10 кредитов за изображение",
    "Видео: ролик 5 секунд — 130 кредитов",
    "До 5 функций на сайт",
    "Импорт репозитория до 600 МБ",
    "Свой домен на каждый сайт",
    "Git-репозитории: подключение и отправка коммитов",
    "Скачивание проекта одним кликом",
    "Своя модель агента по OpenAI-совместимому API",
  ],
  team: [
    "База данных 1 ГБ",
    "20 изображений в день · 10 кредитов за изображение",
    "Видео: ролик 5 секунд — 130 кредитов",
    "До 25 функций на сайт",
    "Импорт репозитория до 1 ГБ",
    "Статика + serverless-функции; контейнерные проекты — только в предпросмотре",
    "Фоновые задания после HTTP-ответа",
    "Терминал и контейнерный предпросмотр",
    "Свой домен, Git и интеграции без ограничений",
    "Компания до 5 мест: общие проекты, кредиты, приглашения и роли",
    "Скачивание проекта одним кликом",
    "Своя модель агента по OpenAI-совместимому API",
  ],
  enterprise: [
    "Компании и отделы без ограничения мест: общие проекты, роли и приглашения",
    "SSO-вход для сотрудников",
    "Журнал аудита действий",
    "Приоритетная поддержка",
  ],
};

/**
 * Кто тариф: личный или командный. Эти пункты всегда стоят первыми в карточке — и в каталоге,
 * и поверх сохранённого в админке списка: ручная правка пунктов не должна прятать с витрины
 * главное отличие тарифов друг от друга.
 */
const LEAD_FEATURES: Record<PaidPlanId, string[]> = {
  pro: ["Личный тариф: без компаний и отделов"],
  team: ["Компания до 5 мест: общие проекты, кредиты, приглашения и роли"],
  enterprise: [
    "Компании и отделы без ограничения мест: общие проекты, роли и приглашения",
    "SSO-вход для сотрудников",
    "Журнал аудита действий",
    "Приоритетная поддержка",
  ],
};

/** Ставит главные пункты карточки первыми и убирает их повторы из остального списка. */
function withLeadFeatures(plan: PaidPlanId, features: string[]) {
  const lead = LEAD_FEATURES[plan];
  return [...lead, ...features.filter(feature => !lead.includes(feature))];
}

function modernFeature(plan: PaidPlanId, feature: string) {
  const normalized = feature.trim();
  if (RETIRED_FEATURE.test(normalized)) return "";
  return LEGACY_FEATURE_REPLACEMENTS[plan][normalized] ?? normalized;
}

/**
 * Пункты карточки: непустой override заменяет каталог; пустой или отсутствующий — каталог.
 * Для бесплатного тарифа каталог остаётся всегда: его условия не продаются и не редактируются.
 * Если после миграции не осталось ни одного пункта, показываем каталог, а не пустую карточку.
 */
export function planDisplayFeatures(plan: PlanId): string[] {
  if (plan === "free") return [...PLAN_CATALOG[plan].features];
  const catalog = withLeadFeatures(plan, [...PLAN_CATALOG[plan].features]);
  const override = planOverride(plan).features;
  if (!override?.length) return catalog;
  const modern = override
    .map(feature => modernFeature(plan, feature))
    .filter((feature): feature is string => Boolean(feature));
  // Две старые строки могли превратиться в одну; повтор не должен показываться дважды.
  const unique = modern.filter((feature, index) => modern.indexOf(feature) === index);
  for (const feature of REQUIRED_FEATURES[plan] ?? []) {
    if (!unique.includes(feature)) unique.push(feature);
  }
  return unique.length ? withLeadFeatures(plan, unique) : catalog;
}

/**
 * Старый клиент админки не присылает `features`. Поле с default [] выглядит как «стереть
 * пункты», поэтому маршрут отдельно сообщает, какие стороны пришли без него, а сохранение
 * оставляет прежний override. Новый админ присылает features всегда — включая [] для возврата
 * к каталогу.
 */
export function planSettingsFeaturePresence(body: unknown): Record<PaidPlanId, boolean> {
  const source = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  const has = (side: PaidPlanId) => {
    const value = source[side];
    return Boolean(value) && typeof value === "object" && !Array.isArray(value) &&
      Object.prototype.hasOwnProperty.call(value, "features");
  };
  return { pro: has("pro"), team: has("team"), enterprise: has("enterprise") };
}

/**
 * Сохранение из админки. Значение проходит ту же проверку, что и форма, а `savePlatformEnv`
 * пишет его шифрованным и обновляет кэш процесса — следующим запросам уже видна новая цена.
 */
export async function savePlanSettings(
  input: PlanSettingsInput,
  options: { preserveFeatures?: Partial<Record<PaidPlanId, boolean>> } = {},
) {
  const parsed = planSettingsSchema.parse(input);
  const keepFeatures = (side: PaidPlanId, values: PlanSettingsValues) => {
    if (!options.preserveFeatures?.[side]) return values.features;
    const existing = planOverride(side).features;
    return existing ? [...existing] : values.features;
  };
  // Старый клиент админки не знает про годовую скидку: без поля остаётся сохранённое значение,
  // иначе каждое сохранение месячной цены тихо обнуляло бы скидку за год.
  const keepAnnual = (side: PaidPlanId, values: PlanSettingsValues) =>
    values.annualDiscountPercent ?? planOverride(side).annualDiscountPercent ?? 0;
  // Точная сумма за год: без поля остаётся сохранённая, 0 сбрасывает её.
  const keepAnnualPrice = (side: PaidPlanId, values: PlanSettingsValues) => {
    if (values.annualPriceRub === undefined) return planOverride(side).annualPriceRub;
    return values.annualPriceRub > 0 ? values.annualPriceRub : undefined;
  };
  const payload: StoredPlanSettings = {
    version: 1,
    plans: {
      pro: {
        ...parsed.pro,
        annualDiscountPercent: keepAnnual("pro", parsed.pro),
        annualPriceRub: keepAnnualPrice("pro", parsed.pro),
        features: keepFeatures("pro", parsed.pro),
      },
      team: {
        ...parsed.team,
        annualDiscountPercent: keepAnnual("team", parsed.team),
        annualPriceRub: keepAnnualPrice("team", parsed.team),
        features: keepFeatures("team", parsed.team),
      },
      enterprise: parsed.enterprise ? {
        ...parsed.enterprise,
        annualDiscountPercent: keepAnnual("enterprise", parsed.enterprise),
        annualPriceRub: keepAnnualPrice("enterprise", parsed.enterprise),
        features: keepFeatures("enterprise", parsed.enterprise),
      } : planOverride("enterprise"),
    },
  };
  const result = await savePlatformEnv({ [PLAN_SETTINGS_ENV]: JSON.stringify(payload) });
  const skipped = result.skipped.find(item => item.name === PLAN_SETTINGS_ENV);
  if (skipped) throw new Error(skipped.message);
  return result;
}
