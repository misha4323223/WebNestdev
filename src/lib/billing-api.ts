import { apiJson } from "./api";
import type { PlanEntitlements } from "./entitlements-api";

export type PlanId = "free" | "pro" | "team" | "enterprise";
export type PlanLimits = {
  projects: number;
  /** 10 запусков агента в день на бесплатном тарифе; null — дневного лимита нет (расход ограничен кредитами). */
  agentRunsPerDay: number | null;
  /** @deprecated Недельного лимита запусков больше нет; оставлено для старых серверов. */
  agentRunsPerWeek?: number | null;
  /** null — это режим запуска, а не квота тарифа; счётчик остаётся только в аналитике. */
  browserChecksPerDay: number | null;
  webSearchesPerDay: number;
  storageBytes?: number;
  /** Квота встроенной базы NestDev; 0 — база не входит в тариф. */
  databaseBytes?: number;
  /** Месячный бюджет кредитов; 0 или отсутствие — кредитов нет, работает дневной лимит запусков. */
  agentCreditsPerMonth?: number;
  /** Сырые токены для аналитики; пользовательский лимит теперь считается в кредитах. */
  agentTokensPerMonth?: number;
};
export type Plan = {
  id: PlanId;
  name: string;
  /** Цена с сервера: сумма и подпись приходят из одного места, интерфейс их не хранит. */
  priceLabel: string;
  priceRub?: number;
  /** Цена до скидки: показывается зачёркнутой, если скидка включена. */
  basePriceLabel?: string;
  basePriceRub?: number;
  discountPercent?: number;
  /** Годовая оплата: цена, база до скидки и скидка за год. */
  annualPriceLabel?: string;
  annualPriceRub?: number;
  annualBasePriceLabel?: string;
  annualBasePriceRub?: number;
  annualDiscountPercent?: number;
  /** Сколько кредитов тариф даёт за год: 12 месячных пулов. */
  annualCredits?: number;
  tagline: string;
  description: string;
  audience: string;
  recommended: boolean;
  limits: PlanLimits;
  features: string[];
  details: string[];
};
export type Usage = {
  date: string;
  /** Понедельник текущей недели: начало недели для истории. */
  weekStart: string;
  /** Запуски за сегодня — по нему проверяется дневной лимит бесплатного тарифа. */
  agentRuns: number;
  /** Запуски с понедельника — история и совместимость. */
  agentRunsWeek: number;
  browserChecks: number;
  webSearches: number;
};
/**
 * Бюджет кредитов: `planLimit` — месячный пул тарифа, `purchased` — неистраченные докупленные
 * кредиты, которые не сгорают. `limit` — их общая сумма.
 */
export type CreditBudget = {
  month: string;
  used: number;
  planLimit: number;
  limit: number;
  bonus?: number;
  purchased: number;
  remaining: number;
};
/** Сырой токенный пул оставлен для совместимости и аналитики. */
export type TokenBudget = { month: string; used: number; limit: number; remaining: number };
/** Состояние квоты считает сервер: пороги 80% и 100% должны совпадать на всех экранах. */
export type StorageState = "ok" | "warning" | "full";
export type StorageProject = { id: string; name: string; sizeBytes: number; measuredAt: string | null };
export type Storage = {
  usedBytes: number;
  hostingBytes?: number;
  mediaBytes?: number;
  limitBytes: number;
  state?: StorageState;
  measuredAt?: string | null;
  projects?: StorageProject[];
};
export type CostRun = { promptTokens: number; completionTokens: number; cachedPromptTokens: number; exact: boolean; costEstimate: number | null; createdAt: string };
/** Публичная строка расхода: только имя NestDev, без upstream-модели. */
export type CostModel = { id: string; name: string; promptTokens: number; completionTokens: number; runs: number };
export type Cost = {
  date: string;
  runs: number;
  promptTokens: number;
  completionTokens: number;
  /** Входные токены из кэша провайдера; уже входят в promptTokens. */
  cachedPromptTokens: number;
  exact: boolean;
  pricesConfigured: boolean;
  costEstimate: number | null;
  currency: string;
  /** Расход за сегодня по публичным моделям NestDev. */
  models?: CostModel[];
  lastRun: CostRun | null;
};
/** Один день истории: из него складывается график трат и список последних дней. */
export type BillingHistoryDay = {
  date: string;
  agentRuns: number;
  browserChecks: number;
  webSearches: number;
  runs: number;
  promptTokens: number;
  completionTokens: number;
  cachedPromptTokens: number;
  /** Списано кредитов за день; на бесплатном тарифе всегда 0. */
  credits: number;
  /** Из них — за генерацию картинок (только кредиты, без токенов). */
  imageCredits?: number;
  /** Из них — за генерацию видео (цена по секундам ролика). */
  videoCredits?: number;
  costEstimate: number | null;
};
export type BillingHistory = { currency: string; pricesConfigured: boolean; days: BillingHistoryDay[] };
/**
 * Подписка: `status: "canceled"` значит «действует до renewsAt, но автопродление выключено».
 * `paymentConnected` говорит, настроен ли приём денег — без него кнопки оплаты не показываются.
 */
export type Subscription = {
  plan: PlanId;
  planName: string;
  priceLabel: string;
  status: "active" | "canceled";
  startedAt: string;
  renewsAt: string | null;
  /** Период оплаты действующей подписки: месяц или год. */
  period?: PayPeriod;
  months?: number;
  paymentConnected: boolean;
  autoRenew: boolean;
  amountRub: number;
  recurringAvailable: boolean;
};
export type Balance = { amount: number; currency: string; paymentsConnected: boolean };
export type PaymentStatus = "pending" | "paid" | "failed";
export type BillingPayment = {
  invId: number;
  plan: PlanId;
  planName: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  kind: "initial" | "renewal";
  /** Срок оплаченного периода: 1 или 12 месяцев. */
  months?: number;
  createdAt: string;
  paidAt: string | null;
};
/** Старый пресет докупки: оставлен для совместимости, новый интерфейс его не использует. */
export type CreditPack = {
  id: string;
  credits: number;
  priceRub: number;
  priceLabel: string;
  name: string;
  note: string;
  recommended: boolean;
};
/** Настройки произвольной докупки: границы и цена за 1000 кредитов. */
export type CreditTopUp = {
  pricePer1000Rub: number;
  pricePer1000Label: string;
  minCredits: number;
  maxCredits: number;
  minAmountRub: number;
  maxAmountRub: number;
  currency: "RUB";
};
export type CreditPurchase = {
  invId: number;
  packId: string;
  credits: number;
  amount: number;
  currency: string;
  status: PaymentStatus;
  createdAt: string;
  paidAt: string | null;
};
/** The plan catalog, the limits of the account's own plan and today's usage. */
export type BillingData = {
  plans: Plan[];
  plan?: PlanId;
  limits: PlanLimits;
  /** Возможности действующего тарифа; сервер проверяет их сам. */
  entitlements?: PlanEntitlements;
  usage: Usage;
  credits?: CreditBudget;
  tokens?: TokenBudget;
  storage?: Storage;
  cost: Cost;
  subscription?: Subscription;
  balance?: Balance;
  history?: BillingHistory;
  payments?: BillingPayment[];
  paymentsEnabled?: boolean;
  /** @deprecated Новый интерфейс покупает произвольное количество через `creditTopUp`. */
  creditPacks?: CreditPack[];
  creditTopUp?: CreditTopUp;
  creditPurchases?: CreditPurchase[];
  /** Доступ к «Интерпрайзу» по почте: открывает компании, но не меняет тариф. */
  enterpriseAccess?: { active: boolean; until: string | null };
};
export type Checkout = { invId: number; paymentUrl: string; amount: number; currency: string; test: boolean };
/**
 * Ответ предпросмотра промокода. `token` не задаёт сумму: сервер проверяет его и заново
 * считает цену при создании счёта, поэтому подменить скидку в запросе нельзя.
 */
export type PromoPreview = {
  valid: true;
  codeHint: string;
  discountPercent: number;
  effectiveDiscountPercent: number;
  baseAmount: number;
  planAmount: number;
  amount: number;
  savings: number;
  token: string;
  expiresInSeconds: number;
};
import { formatDate, formatNumber } from "./i18n/format";
import { t } from "./i18n/translate";

export type CreditCheckout = Checkout & { credits: number; packId?: string };

export const getBilling = () => apiJson<BillingData>("/api/billing");

/**
 * Ручной пересчёт размера хранилища. Нужен после удаления файлов или `node_modules`:
 * ночная сверка обновит число только завтра, а человек ждёт ответа сразу.
 */
export const refreshStorage = () => apiJson<{ projects: number; measured: number; storage: Storage }>(
  "/api/account/storage/refresh", { method: "POST" });

/** Единый формат байтов для квоты: настройки, колонка и страница подписки должны читать одно и то же. */
export function bytesLabel(value: number): string {
  // Целые гигабайты и мегабайты печатаются без «.0»: лимит тарифа читается как «500 МБ», а не «500.0 МБ».
  const size = (amount: number) => formatNumber(amount, { maximumFractionDigits: 1 });
  if (value < 1024) return t("billing.bytes.b", { value: formatNumber(value) });
  if (value < 1024 * 1024) return t("billing.bytes.kb", { value: formatNumber(Math.round(value / 1024)) });
  if (value < 1024 * 1024 * 1024) return t("billing.bytes.mb", { value: size(value / 1024 / 1024) });
  return t("billing.bytes.gb", { value: size(value / 1024 / 1024 / 1024) });
}

/**
 * Счёт на оплату: сумму и ссылку на платёжную страницу считает сервер, а `autoRenew` — отдельное
 * согласие человека на регулярные списания; без него счёт разовый. `promoToken` получен
 * предпросмотром и лишь подтверждает, какой код проверял человек.
 */
/** Период оплаты: месяц или год. Сумму за год считает сервер. */
export type PayPeriod = "month" | "year";

export const startCheckout = (plan: "pro" | "team", autoRenew: boolean, promoToken?: string, period: PayPeriod = "month") => apiJson<Checkout>("/api/billing/checkout", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ plan, period, autoRenew, ...(promoToken ? { promoToken } : {}) }),
});

/** Цена карточки по выбранному периоду: интерфейс не считает год сам. */
export function planPriceFor(plan: Plan, period: PayPeriod): string {
  if (plan.id === "free") return plan.priceLabel;
  return period === "year" ? plan.annualPriceLabel ?? plan.priceLabel : plan.priceLabel;
}

export function planBasePriceFor(plan: Plan, period: PayPeriod): string {
  return period === "year" ? plan.annualBasePriceLabel ?? plan.basePriceLabel ?? "" : plan.basePriceLabel ?? "";
}

export function planDiscountFor(plan: Plan, period: PayPeriod): number {
  if (plan.id === "free") return 0;
  return period === "year" ? plan.annualDiscountPercent ?? 0 : plan.discountPercent ?? 0;
}

/** Кредиты тарифа за выбранный период: за год их 12 месячных пулов. */
export function planCreditsFor(plan: Plan, period: PayPeriod): number {
  const monthly = plan.limits.agentCreditsPerMonth ?? 0;
  return period === "year" ? monthly * 12 : monthly;
}

/**
 * Пункт карточки с кредитами говорит о периоде явно: при годовой оплате «в месяц» вводило бы
 * в заблуждение, потому что за год тариф даёт двенадцать таких пулов.
 */
export function planFeatureFor(feature: string, plan: Plan, period: PayPeriod): string {
  if (period !== "year" || !(plan.limits.agentCreditsPerMonth ?? 0)) return feature;
  if (!/кредитов на агента в месяц/i.test(feature)) return feature;
  return creditsLabel(planCreditsFor(plan, period)) + " кредитов на агента в год";
}

/** Предпросмотр промокода: сервер отвечает итоговой суммой и короткоживущим токеном. */
export const previewPromoCode = (code: string, plan: "pro" | "team") => apiJson<PromoPreview>("/api/billing/promo/preview", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ code, plan }),
});

/** Докупка кредитов — разовый платёж; количество выбирает человек, цену считает сервер. */
export const startCreditCheckout = (credits: number) => apiJson<CreditCheckout>("/api/billing/credits/checkout", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ credits }),
});

/** Та же формула, что на сервере: целые рубли, округление вверх. */
export function creditPriceRub(credits: number, pricePer1000Rub: number): number {
  return Math.max(1, Math.ceil(Math.max(1, Math.trunc(credits)) * pricePer1000Rub / 1_000));
}

/** Автопродление: сервер сам проверяет, доступно ли оно для подписки. */
export const updateAutoRenew = (autoRenew: boolean) => apiJson<{ subscription: Subscription }>("/api/billing/subscription", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ autoRenew }),
});

/**
 * Оплата пока не подключена. Это единственный случай, когда выбранный тариф остаётся пожеланием —
 * строка объясняет состояние одинаково на всех экранах и не показывает внутреннюю настройку сервера.
 */
export const paymentsPendingNotice = () => t("billing.notice.soon");

export const paymentNotice = (billing: BillingData | null | undefined) => billing?.paymentsEnabled
  ? t("billing.notice.paid")
  : paymentsPendingNotice();

/** Кредиты в человеческом виде: «5 000», а не «5000» — так их читают в сравнении тарифов. */
export function creditsLabel(value: number): string {
  return formatNumber(Math.max(0, Math.round(value)));
}

export const dateLabel = (value: string | null) => value ? formatDate(value, { day: "numeric", month: "long", year: "numeric" }) : "—";
export const moneyLabel = (value: number | null, currency: string) => value == null ? "—" : formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: value < 0.01 ? 4 : 2 }) + " " + currency;
/** Баланс — в рублях и без копеек: это счёт аккаунта, а не оценка расхода модели. */
export const balanceLabel = (balance: Balance | undefined) => {
  if (!balance) return "—";
  const amount = formatNumber(balance.amount);
  return balance.currency === "RUB" ? amount + " ₽" : amount + " " + balance.currency;
};
/** Сумма платежа — в рублях, без копеек: подписка стоит целое число рублей. */
export const rubLabel = (value: number) => formatNumber(value) + " ₽";
export const paymentStatusLabel = (status: PaymentStatus) => status === "paid"
  ? t("billing.status.paid")
  : status === "failed" ? t("billing.status.failed") : t("billing.status.pending");
/** Короткая дата дня истории: «20 окт». */
export const shortDayLabel = (date: string) => formatDate(date + "T00:00:00Z", { day: "numeric", month: "short", timeZone: "UTC" });
