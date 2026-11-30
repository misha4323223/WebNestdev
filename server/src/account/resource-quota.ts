import { limitsForPlan, type PlanId } from "./plans.js";

/**
 * Сколько контейнеров песочницы один аккаунт держит одновременно.
 *
 * `SANDBOX_MAX_PER_USER` переопределяет тариф: на маленькой ВМ администратору нужно уметь
 * поставить более строгое число, не меняя каталог. `0` — без ограничения на аккаунт (тогда
 * действует только потолок хоста `SANDBOX_MAX_CONCURRENT`).
 */
export function concurrentSandboxLimitFor(plan: PlanId): number {
  const raw = process.env.SANDBOX_MAX_PER_USER?.trim();
  if (raw === "0") return 0;
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  return limitsForPlan(plan).resourceLimits.concurrentSandbox;
}
