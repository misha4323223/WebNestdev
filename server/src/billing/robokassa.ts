import { createHash, timingSafeEqual } from "node:crypto";
import { getPlatformEnv } from "../platform/platform-env.js";
import { PLAN_CATALOG, type PlanId } from "../account/plans.js";
import { planDisplayDescription, planDisplayFeatures, planDisplayName, planOverride, type PaidPlanId } from "./plan-settings.js";

/**
 * Robokassa: денежная часть подписки.
 *
 * Здесь только чистая часть — канонические строки для подписи, ссылка на оплату, JSON чека и
 * запрос повторного списания. Ключи читаются через `getPlatformEnv`: значение из панели
 * «Ключи сервера» побеждает, переменная окружения продолжает работать, а стенд без ключей
 * просто сообщает, что оплата не настроена (см. docs/ROBOKASSA.md).
 */

export const ROBOKASSA_PAYMENT_URL = "https://auth.robokassa.ru/Merchant/Index.aspx";
export const ROBOKASSA_RECURRING_URL = "https://auth.robokassa.ru/Merchant/Recurring";

/** Алгоритм подписи выбирается в технических настройках магазина; MD5 — значение по умолчанию. */
const HASHES = new Set(["md5", "sha1", "sha256", "sha384", "sha512", "ripemd160"]);

export type RobokassaConfig = {
  login: string;
  password1: string;
  password2: string;
  hash: string;
  /** IsTest=1 и тестовые пароли магазина: живые деньги не списываются. */
  testMode: boolean;
  /** Услуга «Периодические платежи» включена в магазине (её включает менеджер Робокассы). */
  recurring: boolean;
  /**
   * Отправлять Receipt JSON. Включено по умолчанию: без состава заказа Робокасса не формирует
   * чек, даже когда фискализация идёт через «Робочеки СМЗ».
   */
  receipt: boolean;
  /** Заданы ли логин и оба пароля — без них оплата недоступна. */
  configured: boolean;
};

function flag(name: string) {
  return /^(1|true|yes|да)$/i.test((getPlatformEnv(name) ?? "").trim());
}

function text(name: string) {
  return (getPlatformEnv(name) ?? "").trim();
}

/**
 * Receipt нужен всегда, когда фискализация идёт через Робокассу: без номенклатуры она не
 * выпускает чек и просит зарегистрировать доход вручную. Поэтому пустое значение — это
 * «включено»; выключить можно только явным `0` для магазина без фискализации.
 */
function receiptEnabled() {
  return !/^(0|false|no|нет)$/i.test(text("ROBOKASSA_RECEIPT"));
}

export function robokassaConfig(): RobokassaConfig {
  const login = text("ROBOKASSA_LOGIN");
  const password1 = text("ROBOKASSA_PASSWORD_1");
  const password2 = text("ROBOKASSA_PASSWORD_2");
  const configuredHash = text("ROBOKASSA_HASH").toLowerCase();
  return {
    login,
    password1,
    password2,
    hash: HASHES.has(configuredHash) ? configuredHash : "md5",
    testMode: flag("ROBOKASSA_TEST_MODE"),
    recurring: flag("ROBOKASSA_RECURRING"),
    receipt: receiptEnabled(),
    configured: Boolean(login && password1 && password2),
  };
}

/** Строка старта службы: по ней видно, настроена ли оплата и в каком режиме. */
export function describeBilling(config: RobokassaConfig = robokassaConfig()) {
  if (!config.configured) return "billing: Robokassa не настроена (ROBOKASSA_LOGIN, ROBOKASSA_PASSWORD_1, ROBOKASSA_PASSWORD_2)";
  return "billing: Robokassa " + config.hash + (config.testMode ? ", тестовый режим" : "") + (config.recurring ? ", автопродление" : "") + (config.receipt ? ", чеки" : "");
}

/** Сумма в том виде, в каком её ждёт Robokassa: рубли с копейками и точкой. */
export function formatAmount(amount: number) {
  return amount.toFixed(2);
}

/** Цена из старого ключа окружения; null, если ключ не задан или испорчен. */
function configuredPriceRub(plan: PlanId): number | null {
  const configured = Number((getPlatformEnv("ROBOKASSA_PRICE_" + plan.toUpperCase()) ?? "").trim().replace(",", "."));
  if (!Number.isFinite(configured) || configured <= 0) return null;
  return Math.round(configured);
}

/**
 * Базовая цена до скидки. Сначала значение из админского раздела «Тарифы и скидки», затем
 * прежний ключ ROBOKASSA_PRICE_* и только потом каталожная база. Так старые настройки
 * продолжают работать, а новая форма не требует выкатки.
 */
export function planBasePriceRub(plan: PlanId): number {
  if (plan === "free") return 0;
  const override = planOverride(plan).priceRub;
  if (override && override > 0) return Math.round(override);
  return configuredPriceRub(plan) ?? PLAN_CATALOG[plan].basePriceRub;
}

/**
 * Скидка на тариф в процентах: 0 — её нет, 90 — максимум, который принимает админка.
 *
 * Явно заданная цена (в админке или старым ключом ROBOKASSA_PRICE_*) считается итоговой:
 * каталожная скидка к ней не применяется, иначе прежняя настройка 990 ₽ внезапно стала бы 653 ₽.
 * Скидка каталога работает только для базовой цены по умолчанию.
 */
export function planDiscountPercent(plan: PlanId): number {
  if (plan === "free") return 0;
  const override = planOverride(plan);
  if (override.discountPercent !== undefined) return override.discountPercent;
  if (override.priceRub && override.priceRub > 0) return 0;
  if (configuredPriceRub(plan) !== null) return 0;
  return PLAN_CATALOG[plan].discountPercent;
}

/** Итоговая цена: именно она попадает в счёт, чек и витрину. */
export function planPriceRub(plan: PlanId): number {
  const base = planBasePriceRub(plan);
  const discount = planDiscountPercent(plan);
  if (!discount) return base;
  return Math.max(1, Math.round(base * (100 - discount) / 100));
}

/** Сколько месяцев в годовой подписке: по нему считается срок и сумма. */
export const ANNUAL_MONTHS = 12;

/**
 * Скидка на годовую оплату в процентах: 0 — её нет (значение по умолчанию), 90 — максимум.
 * Живёт в админском разделе «Тарифы и скидки» рядом с месячной ценой и скидкой.
 */
export function planAnnualDiscountPercent(plan: PlanId): number {
  if (plan === "free") return 0;
  return planOverride(plan).annualDiscountPercent ?? 0;
}

/**
 * Базовая цена за год: 12 месячных цен после скидки тарифа. Годовая скидка считается уже от
 * этой суммы, поэтому две скидки не складываются неожиданным образом.
 */
export function planAnnualBasePriceRub(plan: PlanId): number {
  if (plan === "free") return 0;
  return planPriceRub(plan) * ANNUAL_MONTHS;
}

/**
 * Итоговая цена за год — именно её платит человек при годовой подписке. Точная сумма из
 * админки (`annualPriceRub`) важнее процента: владелец может поставить конкретную цену года.
 */
/** Годовая цена по умолчанию для тарифов, у которых она не равна 12 месячным. */
const CATALOG_ANNUAL_PRICE_RUB: Partial<Record<PlanId, number>> = { enterprise: 49_900 };

export function planAnnualPriceRub(plan: PlanId): number {
  if (plan === "free") return 0;
  const fixed = planOverride(plan).annualPriceRub ?? CATALOG_ANNUAL_PRICE_RUB[plan];
  if (fixed && fixed > 0) return Math.round(fixed);
  const base = planAnnualBasePriceRub(plan);
  if (!base) return 0;
  const discount = planAnnualDiscountPercent(plan);
  if (!discount) return base;
  return Math.max(1, Math.round(base * (100 - discount) / 100));
}

function amountLabel(amount: number) {
  return amount.toLocaleString("ru-RU") + " ₽";
}

export function planPriceLabel(plan: PlanId) {
  return amountLabel(planPriceRub(plan));
}

export function planBasePriceLabel(plan: PlanId) {
  return amountLabel(planBasePriceRub(plan));
}

export function planAnnualPriceLabel(plan: PlanId) {
  return amountLabel(planAnnualPriceRub(plan));
}

export function planAnnualBasePriceLabel(plan: PlanId) {
  return amountLabel(planAnnualBasePriceRub(plan));
}

/** Каталог тарифов в том виде, в каком его видит интерфейс: цена приходит с сервера. */
export function publicPlans() {
  return Object.values(PLAN_CATALOG).map(plan => {
    const basePriceRub = planBasePriceRub(plan.id);
    const discountPercent = planDiscountPercent(plan.id);
    return {
      ...plan,
      name: planDisplayName(plan.id),
      description: planDisplayDescription(plan.id),
      features: planDisplayFeatures(plan.id),
      priceRub: planPriceRub(plan.id),
      priceLabel: planPriceLabel(plan.id),
      basePriceRub,
      basePriceLabel: planBasePriceLabel(plan.id),
      discountPercent,
      // Годовая оплата: строки карточки и счёт читают одну и ту же сумму.
      annualPriceRub: planAnnualPriceRub(plan.id),
      annualPriceLabel: planAnnualPriceLabel(plan.id),
      annualBasePriceRub: planAnnualBasePriceRub(plan.id),
      annualBasePriceLabel: planAnnualBasePriceLabel(plan.id),
      annualDiscountPercent: planAnnualDiscountPercent(plan.id),
      // Кредиты за год: тариф выдаёт кредиты помесячно, поэтому за год их 12 месячных пулов.
      annualCredits: plan.limits.agentCreditsPerMonth * ANNUAL_MONTHS,
    };
  });
}

export type PlanAdminView = {
  id: PaidPlanId;
  name: string;
  description: string;
  /** Актуальные пункты карточки: override, иначе каталог. */
  features: string[];
  /** Базовая цена для формы: скидка считается уже на сервере. */
  priceRub: number;
  discountPercent: number;
  priceLabel: string;
  basePriceLabel: string;
  /** Скидка за год, %: админка показывает и меняет её рядом с месячной. */
  annualDiscountPercent: number;
  /** Точная сумма за год в рублях для формы: 0 — не задана, год считается по скидке. */
  annualPriceRub: number;
  annualPriceLabel: string;
  annualBasePriceLabel: string;
};

/** Данные для формы админки: только платные тарифы и базовая цена без скидки. */
export function planAdminList(): PlanAdminView[] {
  return publicPlans().filter(plan => plan.id !== "free").map(plan => ({
    id: plan.id as PaidPlanId,
    name: plan.name,
    description: plan.description,
    features: plan.features,
    priceRub: plan.basePriceRub,
    discountPercent: plan.discountPercent,
    priceLabel: plan.priceLabel,
    basePriceLabel: plan.basePriceLabel,
    annualDiscountPercent: plan.annualDiscountPercent,
    annualPriceRub: planOverride(plan.id).annualPriceRub ?? 0,
    annualPriceLabel: plan.annualPriceLabel,
    annualBasePriceLabel: plan.annualBasePriceLabel,
  }));
}

/** Строка, которую подписывает магазин при создании платежа (пароль №1). */
export function paymentSignatureBase(input: {
  login: string;
  outSum: string;
  invId: number | string;
  password1: string;
  /** Уже URL-кодированный Receipt: Robokassa подписывает его в этом виде. */
  receipt?: string;
}) {
  return [input.login, input.outSum, String(input.invId), ...(input.receipt ? [input.receipt] : []), input.password1].join(":");
}

/** Строка, которую подписывает магазин в уведомлении ResultURL (пароль №2). */
export function resultSignatureBase(outSum: string, invId: number | string, password2: string) {
  return [outSum, String(invId), password2].join(":");
}

export function signValue(base: string, hash: string) {
  return createHash(hash).update(base, "utf8").digest("hex");
}

/** Сравнение подписей без утечки по времени: длины и алфавит проверяются до timingSafeEqual. */
export function sameSignature(expected: string, received: string) {
  const left = expected.trim().toLowerCase();
  const right = received.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(left) || !/^[0-9a-f]+$/.test(right) || left.length !== right.length) return false;
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

/**
 * Чек для фискализации. Позиция — подписка на месяц; НПД не платит НДС, поэтому `tax: "none"`.
 * У добровольного доната позиция другая: это не подписка и не период, поэтому в названии нет
 * ни месяца, ни тарифа — иначе чек обещал бы человеку услугу, которой он не покупал.
 * Название позиции — до 128 символов, как требует документация Робокассы.
 */
export function buildReceipt(input: { planName: string; amount: number; months?: number; credits?: number; kind?: "subscription" | "donation" | "credits" }) {
  const months = input.months ?? 1;
  const name = input.kind === "donation"
    ? "Добровольная поддержка проекта NestDev"
    : input.kind === "credits"
      ? "Кредиты NestDev — " + (input.credits ?? 0).toLocaleString("ru-RU") + " шт."
      : "Подписка NestDev «" + input.planName + "», " + months + " мес.";
  return JSON.stringify({
    items: [{
      name: name.slice(0, 128),
      quantity: 1,
      sum: input.amount,
      payment_method: "full_payment",
      payment_object: "service",
      tax: "none",
    }],
  });
}

/** Значение Receipt в том виде, в каком оно участвует в подписи и уходит в запросе. */
export function encodeReceipt(receipt: string) {
  return encodeURIComponent(receipt);
}

export type PaymentLinkInput = {
  config: RobokassaConfig;
  plan: PlanId;
  planName: string;
  invId: number;
  amount: number;
  description: string;
  email?: string;
  /** Донат и кредиты отличаются позицией чека: подписки и периода у них нет. */
  kind?: "subscription" | "donation" | "credits";
  /** Количество кредитов для позиции чека. */
  credits?: number;
  /** Отдельное согласие человека на регулярные списания: с ним платёж становится первым в серии. */
  recurring?: boolean;
  /** Срок подписки для чека: 1 месяц или 12 месяцев при годовой оплате. */
  months?: number;
};

/**
 * Ссылка на страницу оплаты. Параметры собираются вручную, а не через URLSearchParams: Receipt
 * кодируется до подписи, и повторное кодирование изменило бы подписанное значение.
 *
 * SuccessUrl2/FailUrl2 здесь не передаются: адреса возврата задаются в кабинете Робокассы
 * (SuccessURL/FailURL), поэтому они не входят в подпись и не могут разойтись с подписью.
 */
export function buildPaymentUrl(input: PaymentLinkInput) {
  const config = input.config;
  const outSum = formatAmount(input.amount);
  const receipt = config.receipt ? encodeReceipt(buildReceipt({
    planName: input.planName,
    amount: input.amount,
    ...(input.months ? { months: input.months } : {}),
    ...(input.kind ? { kind: input.kind } : {}),
    ...(input.credits ? { credits: input.credits } : {}),
  })) : undefined;
  const signature = signValue(paymentSignatureBase({
    login: config.login,
    outSum,
    invId: input.invId,
    password1: config.password1,
    ...(receipt ? { receipt } : {}),
  }), config.hash);

  const params: Array<[string, string]> = [
    ["MerchantLogin", config.login],
    ["OutSum", outSum],
    ["InvId", String(input.invId)],
    ["Description", input.description.slice(0, 100)],
    ["Culture", "ru"],
    ["Encoding", "utf-8"],
    ["SignatureValue", signature],
  ];
  if (input.email) params.push(["Email", input.email]);
  if (config.testMode) params.push(["IsTest", "1"]);
  // `Recurring=true` открывает серию списаний, поэтому ставится только для тарифов и только по
  // отдельному согласию человека: без этой отметки платёж остаётся разовым (см. 376-ФЗ).
  if (config.recurring && input.recurring && input.kind !== "donation" && input.kind !== "credits") params.push(["Recurring", "true"]);
  if (receipt) params.push(["Receipt", receipt]);

  // Receipt кодируется второй раз, как в справочных примерах Робокассы: на проводе лежит уже
  // закодированное значение, а подписано ровно оно. Раскодировав один раз, магазин получает
  // ту же строку, которую проверяет в подписи.
  return {
    url: ROBOKASSA_PAYMENT_URL + "?" + params.map(([name, value]) => name + "=" + encodeURIComponent(value)).join("&"),
    signature,
    outSum,
  };
}

export type RecurringChargeInput = {
  config: RobokassaConfig;
  /** Новый номер операции: его же вернёт ResultURL и по нему списание найдёт свой платёж. */
  invId: number;
  /** Номер первого платежа серии, а не предыдущего списания. */
  parentInvId: number;
  amount: number;
  description: string;
  /** Название тарифа для позиции чека. Нужно только при включённом Receipt. */
  planName: string;
  /** Срок очередного списания: 1 месяц или 12 месяцев, как у самой подписки. */
  months?: number;
};

/**
 * Тело запроса на повторное списание. Вынесено отдельно от сети, чтобы подпись и Receipt можно
 * было проверить тестом: `PreviousInvoiceID` участвует в запросе, но не в подписи (так требует
 * документация Robokassa), а Receipt при включённой фискализации встаёт перед паролем №1.
 */
export function buildRecurringBody(input: RecurringChargeInput) {
  const outSum = formatAmount(input.amount);
  const receipt = input.config.receipt
    ? encodeReceipt(buildReceipt({ planName: input.planName, amount: input.amount, months: input.months ?? 1 }))
    : undefined;
  const params = new URLSearchParams({
    MerchantLogin: input.config.login,
    InvoiceID: String(input.invId),
    PreviousInvoiceID: String(input.parentInvId),
    OutSum: outSum,
    Description: input.description.slice(0, 100),
  });
  if (receipt) params.set("Receipt", receipt);
  params.set("SignatureValue", signValue(paymentSignatureBase({
    login: input.config.login,
    outSum,
    invId: input.invId,
    password1: input.config.password1,
    ...(receipt ? { receipt } : {}),
  }), input.config.hash));
  return params.toString();
}

/**
 * Повторное списание. `OK+InvId` в ответе значит только «операция создана»: деньги списаны,
 * когда пришло уведомление ResultURL с этим InvId и верной подписью.
 */
export async function chargeRecurring(input: RecurringChargeInput) {
  const response = await fetch(ROBOKASSA_RECURRING_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: buildRecurringBody(input),
  });
  const text = (await response.text()).trim();
  return { ok: response.ok && /^OK/i.test(text), status: response.status, text: text.slice(0, 300) };
}
