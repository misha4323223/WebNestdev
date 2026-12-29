import { getPlatformEnv } from "../platform/platform-env.js";

/**
 * Кредиты — единица стоимости работы модели, а не ещё один счётчик токенов.
 *
 * У каждой модели своя цена входа и выхода, поэтому один и тот же объём токенов у Max и Mini
 * стоит по-разному. Кредит нормализует эту разницу: пользователь видит один бюджет, а списание
 * зависит от тарифа конкретной модели. Один кредит на основной модели — это примерно 5 200
 * токенов при смеси 90 % входа и 10 % выхода и около 8 000 при фактической смеси 97,5/2,5.
 */
export type CreditRates = {
  /** Сколько кредитов стоит 1 млн входных токенов. */
  inputPerMillion: number;
  /** Сколько кредитов стоит 1 млн выходных токенов; reasoning тоже считается выходом. */
  outputPerMillion: number;
  /** Минимум за один запуск, чтобы короткая задача не стоила ноль. */
  minimumPerRun: number;
};

/**
 * Базовая модель. Ставки откалиброваны по закупке: 8 000 кредитов ≈ 400 ₽ реального расхода у
 * провайдера — примерно 57 млн токенов при фактической смеси 97,5 % входа и 2,5 % выхода.
 */
export const BASE_CREDIT_RATES: CreditRates = {
  inputPerMillion: 100,
  outputPerMillion: 1_020,
  minimumPerRun: 1,
};

/**
 * Стартовые ставки дополнительных моделей. Администратор может изменить их через API:
 * это ориентир, а не жёстко зашитая цена провайдера.
 */
export const DEFAULT_MODEL_CREDIT_RATES: Record<string, CreditRates> = {
  max: { inputPerMillion: 500, outputPerMillion: 5_100, minimumPerRun: 2 },
  mini: { inputPerMillion: 50, outputPerMillion: 510, minimumPerRun: 1 },
};

/**
 * Курс админской надбавки: 1 000 начисленных токенов дают 1 кредит, то есть 1 млн токенов —
 * 1 000 кредитов. Тот же курс виден человеку в уведомлении и в бюджете кредитов.
 */
export const TOKENS_PER_CREDIT = 1_000;

/** Сколько кредитов даёт надбавка в токенах. Дробные кредиты не начисляются. */
export function creditsFromBonusTokens(tokens: number): number {
  const value = Number.isFinite(tokens) ? Math.max(0, tokens) : 0;
  return Math.floor(value / TOKENS_PER_CREDIT);
}

const MAX_RATE = 1_000_000;
const MAX_MINIMUM = 10_000;

function finiteRate(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_RATE) return fallback;
  // Четыре знака достаточно для пересчёта из цены провайдера; больше — шум в JSON.
  return Math.round(parsed * 10_000) / 10_000;
}

/** Ставки по id: max/mini получают свои значения, остальные — базовые. */
export function defaultCreditRatesFor(id: string): CreditRates {
  return { ...(DEFAULT_MODEL_CREDIT_RATES[id] ?? BASE_CREDIT_RATES) };
}

/**
 * Слияние частичного обновления с уже сохранёнными ставками. Пустое поле не обнуляет ставку:
 * PATCH может прислать только `minimumPerRun`, не переписывая цены токенов.
 */
export function normalizeCreditRates(input: Partial<CreditRates> | null | undefined, fallback: CreditRates): CreditRates {
  const source = input ?? {};
  const minimum = typeof source.minimumPerRun === "number" ? Math.round(source.minimumPerRun) : fallback.minimumPerRun;
  return {
    inputPerMillion: finiteRate(source.inputPerMillion, fallback.inputPerMillion),
    outputPerMillion: finiteRate(source.outputPerMillion, fallback.outputPerMillion),
    minimumPerRun: Number.isFinite(minimum) ? Math.max(0, Math.min(MAX_MINIMUM, minimum)) : fallback.minimumPerRun,
  };
}

/** Проверка перед записью: нулевые ставки не должны появляться у платной модели случайно. */
export function creditRatesProblem(rates: CreditRates): string | null {
  if (!Number.isFinite(rates.inputPerMillion) || rates.inputPerMillion < 0 || rates.inputPerMillion > MAX_RATE) {
    return "creditRates.inputPerMillion: от 0 до 1 000 000";
  }
  if (!Number.isFinite(rates.outputPerMillion) || rates.outputPerMillion < 0 || rates.outputPerMillion > MAX_RATE) {
    return "creditRates.outputPerMillion: от 0 до 1 000 000";
  }
  if (!Number.isInteger(rates.minimumPerRun) || rates.minimumPerRun < 0 || rates.minimumPerRun > MAX_MINIMUM) {
    return "creditRates.minimumPerRun: целое от 0 до 10 000";
  }
  if (rates.inputPerMillion === 0 && rates.outputPerMillion === 0) {
    return "creditRates: хотя бы одна ставка должна быть больше нуля";
  }
  return null;
}

/**
 * Доля ставки входа, которую стоит токен, прочитанный из кэша провайдера.
 *
 * Кэш — экономика платформы, а не скидка клиенту: провайдер берёт за попадание заметно меньше,
 * и эта разница остаётся маржой платформы. Поэтому доля равна 1 — вход из кэша тарифицируется
 * как обычный вход. Значение меньше 1 вернуло бы часть экономии клиенту и уменьшило маржу.
 * `cachedPromptTokens` при этом по-прежнему пишется в `model_usage` и в лог `[cache]`, чтобы
 * доля кэша была видна в аналитике.
 */
export const CACHED_INPUT_SHARE = 1;

/**
 * Сколько кредитов списать за фактический usage. Округление вверх до целого: пользователь не
 * должен видеть дробные кредиты, а платформа не должна терять доли на каждом шаге.
 *
 * `cachedPromptTokens` — часть `promptTokens`, прочитанная из кэша провайдера: она не
 * прибавляется к входу, а заменяет его долю по ставке `CACHED_INPUT_SHARE`. Доля равна 1, то
 * есть кэш стоит как обычный вход и списание не уменьшает: скидку провайдера платформа
 * оставляет себе. Вычитание при этом обязательно — иначе кэш оплачивался бы дважды: в составе
 * `promptTokens` и отдельной ставкой.
 */
export function creditsForUsage(
  rates: CreditRates,
  promptTokens: number,
  completionTokens: number,
  cachedPromptTokens = 0,
): number {
  const prompt = Math.max(0, Number(promptTokens) || 0);
  const completion = Math.max(0, Number(completionTokens) || 0);
  // Кэш не может быть больше входа: провайдер иногда присылает счётчики по разным запросам.
  const cached = Math.min(prompt, Math.max(0, Number(cachedPromptTokens) || 0));
  const fresh = prompt - cached;
  const raw = (fresh / 1_000_000) * rates.inputPerMillion
    + (cached / 1_000_000) * rates.inputPerMillion * CACHED_INPUT_SHARE
    + (completion / 1_000_000) * rates.outputPerMillion;
  return Math.max(rates.minimumPerRun, Math.ceil(raw));
}

/** Во сколько раз модель дороже основной по входу: это подпись «×5» в выборе модели. */
export function creditMultiplier(rates: CreditRates, base: CreditRates = BASE_CREDIT_RATES): number {
  if (base.inputPerMillion <= 0) return 1;
  const ratio = rates.inputPerMillion / base.inputPerMillion;
  return Math.round(Math.max(0, ratio) * 10) / 10;
}

/**
 * Ставки основной модели читаются из platform env: значение, сохранённое админ-приложением,
 * важнее переменной окружения, а без сохранённого значения работает прежний env/базовый набор.
 * Явный `env` нужен тестам и расчётам без общего хранилища.
 */
export function mainCreditRates(env?: NodeJS.ProcessEnv): CreditRates {
  const read = (name: string) => env ? env[name] : getPlatformEnv(name);
  const envNumber = (name: string) => {
    const raw = (read(name) ?? "").trim();
    if (!raw) return undefined;
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
  };
  const input = envNumber("PLATFORM_AI_CREDITS_INPUT_PER_MILLION");
  const output = envNumber("PLATFORM_AI_CREDITS_OUTPUT_PER_MILLION");
  const minimum = envNumber("PLATFORM_AI_CREDITS_MINIMUM_PER_RUN");
  return normalizeCreditRates({
    ...(input !== undefined ? { inputPerMillion: input } : {}),
    ...(output !== undefined ? { outputPerMillion: output } : {}),
    ...(minimum !== undefined ? { minimumPerRun: minimum } : {}),
  }, BASE_CREDIT_RATES);
}
