import type { PlanId } from "../account/plans.js";
import { accountPlanFor } from "../billing/store.js";
import { createLoginChallenge, isTotpEnabled } from "./user-totp.js";

/**
 * Обязательный второй фактор для тарифа «Интерпрайз» (`enterprise`).
 *
 * Правила собраны в одном маленьком модуле, чтобы вход по паролю, подтверждение почты,
 * сброс пароля, OAuth/телефон и проверка существующей сессии не разошлись:
 *  • на активном «Интерпрайзе» без TOTP сессия не выдаётся — сначала настройка кода;
 *  • с включённым TOTP вход всегда просит код (как и на остальных тарифах);
 *  • входы без второго фактора (Яндекс ID, VK ID, телефон) для «Интерпрайза» закрыты.
 */

export const PASSWORDLESS_BLOCKED_MESSAGE =
  "Для тарифа «Интерпрайз» войдите по почте и паролю, затем введите код двухфакторного входа.";

export function planRequiresTwoFactor(plan: PlanId): boolean {
  return plan === "enterprise";
}

export type LoginFactorStep =
  | { kind: "session" }
  | { kind: "code"; challenge: string }
  | { kind: "setup"; challenge: string };

/** Что делать после верной проверки пароля (или перехода по ссылке подтверждения). */
export async function loginFactorStep(userId: string, now = Date.now()): Promise<LoginFactorStep> {
  const plan = await accountPlanFor(userId);
  const totpEnabled = await isTotpEnabled(userId);
  if (totpEnabled) return { kind: "code", challenge: createLoginChallenge(userId, now) };
  if (planRequiresTwoFactor(plan)) return { kind: "setup", challenge: createLoginChallenge(userId, now) };
  return { kind: "session" };
}

/**
 * Активная сессия «Интерпрайза» без включённого TOTP не действует.
 * Так старая сессия, выданная до повышения тарифа, закрывается при первом же запросе.
 */
export async function enterpriseSessionNeedsTwoFactor(userId: string): Promise<boolean> {
  const plan = await accountPlanFor(userId);
  if (!planRequiresTwoFactor(plan)) return false;
  return !(await isTotpEnabled(userId));
}

/** Внешние входы (Яндекс ID, VK ID, телефон) обходят код, поэтому для «Интерпрайза» закрыты. */
export async function enterpriseBlocksPasswordlessLogin(userId: string): Promise<boolean> {
  return planRequiresTwoFactor(await accountPlanFor(userId));
}
