/**
 * Стоимость одного прогона в рублях.
 *
 * Провайдер берёт разные деньги за вход, выход и чтение кэша, а отчёт eval раньше всегда писал
 * `$0.0000`: цен не было ни у адаптера, ни у отчёта. Здесь лежит цена основной модели платформы,
 * взятая из каталога провайдера, и пересчёт фактического usage в рубли. Это закупочная цена, без
 * наценки платформы: она отвечает на вопрос «сколько стоит одна задача», а не «сколько заплатит
 * клиент».
 */
export type TokenPrices = {
  /** Рубли за 1 млн входных токенов. */
  input: number;
  /** Рубли за 1 млн выходных токенов; reasoning считается выходом. */
  output: number;
  /** Рубли за 1 млн токенов, прочитанных из кэша провайдера. */
  cached: number;
};

/**
 * Основная модель — `deepseek/deepseek-v4.1-flash-1017` у Polza AI (провайдер morph).
 * Цены на 13.12.2026: 2,39 ₽ вход, 23,86 ₽ выход, 0,119 ₽ чтение кэша за 1 млн токенов.
 * Каталог меняет цены; значение проверено по странице модели, а не угадано.
 */
export const EVAL_TOKEN_PRICES: Record<string, TokenPrices> = {
  nestdev: { input: 2.39, output: 23.86, cached: 0.119 },
};

/** Цена модели каталога; у Mini и Max пока нет подтверждённой закупочной цены. */
export function evalTokenPrices(model = "nestdev", prices: Record<string, TokenPrices> = EVAL_TOKEN_PRICES): TokenPrices | null {
  return prices[model] ?? null;
}

/** Сколько рублей стоит фактический usage по этим ценам. */
export function costRubForUsage(
  tokens: { input: number; output: number; cached?: number },
  prices: TokenPrices,
): number {
  const input = Math.max(0, Number(tokens.input) || 0);
  const output = Math.max(0, Number(tokens.output) || 0);
  const cached = Math.min(input, Math.max(0, Number(tokens.cached) || 0));
  const fresh = input - cached;
  const rub = (fresh / 1_000_000) * prices.input
    + (cached / 1_000_000) * prices.cached
    + (output / 1_000_000) * prices.output;
  return Math.round(rub * 100) / 100;
}
