import type { BillingData } from "./billing-api";

/**
 * Что входит в бесплатный тариф «Старт» для блоков «Текущий тариф».
 * Берём первые пункты каталога с сервера, а не дублируем текстом: если лимиты
 * «Старта» изменятся в каталоге, блоки обновятся сами.
 */
export function startPlanIncludes(billing: BillingData | null | undefined): string[] {
  const free = billing?.plans.find(plan => plan.id === "free");
  if (!free) return [];
  return free.features.slice(0, 5);
}
