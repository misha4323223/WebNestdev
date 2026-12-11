/**
 * Проверки ИИ-пути для писем и `/api/health`: доля отказов маршрута и доля упавших запусков.
 *
 * Пороги те же, что показывает `/metrics`, но спрашивают они другое: метрика — итог за жизнь
 * процесса, а проверка — последние пять минут. Поэтому здесь окно (`provider-window.ts`), а не
 * суммарные счётчики: маршрут, который раньше падал и был починен, не должен поднимать тревогу
 * каждые пять минут.
 *
 * Проверка одна на маршруты и одна на запуски, а не по письму на каждый маршрут: писем и так
 * немного, а состояние тревоги хранится по id проверки. Чтобы один плохой маршрут не тонул в
 * хороших, доля считается по каждому маршруту отдельно, и в `value` попадает худший. В `detail`
 * — виновники с числами: без них письмо «отказы маршрутов ИИ: 7%» не подсказывает, что чинить.
 */
import type { HealthCheck } from "./thresholds.js";
import { cacheUsageWindow, providerWindowShare, routeStatsSnapshot, runFailureWindow } from "../provider/provider-telemetry.js";

export const PROVIDER_THRESHOLDS = {
  /** Доля отказов маршрута за пять минут. */
  refusalSharePercent: 2,
  /** Доля упавших запусков агента за пять минут. */
  runFailureSharePercent: 1,
  /**
   * Меньше двадцати запросов — статистика из одного-двух отказов: 1 из 3 — это 33%, но это не
   * сломанный маршрут. Такие окна не считаются ни отказом, ни нормой.
   */
  minRequests: 20,
  /**
   * Ниже 40% входа из кэша за окно — префикс промпта перестал быть стабильным: скорее всего
   * срез истории или смена набора инструментов на каждом шаге. У DeepSeek попадание в кэш стоит
   * около 2% от промаха, так что это деньги, а не косметика.
   */
  cacheHitMinPercent: 40,
} as const;

const round = (value: number) => Math.round(value * 10) / 10;

export function providerHealthChecks(now = Date.now()): HealthCheck[] {
  // Отказы считаются по каждому маршруту отдельно: общая доля спрятала бы один сломанный маршрут
  // среди десяти здоровых.
  const measured = routeStatsSnapshot()
    .map(item => ({ ...item, rate: providerWindowShare(item.route, item.model, now) }))
    .filter(item => item.rate.total >= PROVIDER_THRESHOLDS.minRequests && item.rate.share !== null);
  const offenders = measured
    .filter(item => item.rate.share! * 100 > PROVIDER_THRESHOLDS.refusalSharePercent)
    .sort((left, right) => right.rate.share! - left.rate.share!);

  const worst = offenders[0];
  const routesCheck: HealthCheck = {
    id: "provider",
    label: "Маршруты ИИ",
    ok: offenders.length === 0,
    value: worst ? round(worst.rate.share! * 100) : null,
    limit: PROVIDER_THRESHOLDS.refusalSharePercent,
    unit: "percent",
    ...(worst
      ? {
          detail:
            "отказы: " +
            offenders
              .slice(0, 3)
              .map(item => item.route + " — " + round(item.rate.share! * 100) + "% за 5 мин")
              .join("; ") +
            (worst.lastDetail ? " (" + worst.lastDetail.slice(0, 160) + ")" : ""),
        }
      : measured.length
        ? { detail: "за 5 минут: " + measured.length + " маршрут(ов) с нагрузкой" }
        : { detail: "запросов не было" }),
  };

  const runs = runFailureWindow(now);
  const runsKnown = runs.total >= PROVIDER_THRESHOLDS.minRequests && runs.share !== null;
  const runsCheck: HealthCheck = {
    id: "runs",
    label: "Запуски агента",
    ok: runsKnown ? runs.share! * 100 <= PROVIDER_THRESHOLDS.runFailureSharePercent : true,
    value: runs.share === null ? null : round(runs.share * 100),
    limit: PROVIDER_THRESHOLDS.runFailureSharePercent,
    unit: "percent",
    detail: runsKnown
      ? "упало " + runs.bad + " из " + runs.total + " за 5 мин"
      : "меньше " + PROVIDER_THRESHOLDS.minRequests + " запусков за 5 мин — статистики мало",
  };

  const cache = cacheUsageWindow(now);
  const cacheKnown = cache.requests >= PROVIDER_THRESHOLDS.minRequests && cache.share !== null;
  const cacheCheck: HealthCheck = {
    id: "cache",
    label: "Кэш промпта",
    // Здесь хорошее значение — высокое, поэтому сравнение обратное остальным процентам.
    ok: cacheKnown ? cache.share! * 100 >= PROVIDER_THRESHOLDS.cacheHitMinPercent : true,
    value: cache.share === null ? null : round(cache.share * 100),
    limit: PROVIDER_THRESHOLDS.cacheHitMinPercent,
    unit: "percent",
    detail: cacheKnown
      ? "из кэша " + round(cache.share! * 100) + "% входа за 5 мин (" + cache.cached + " из " + cache.prompt + " токенов)"
      : "меньше " + PROVIDER_THRESHOLDS.minRequests + " ответов за 5 мин — статистики мало",
  };

  return [routesCheck, runsCheck, cacheCheck];
}
