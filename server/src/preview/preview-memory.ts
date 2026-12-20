import type { PlanId } from "../account/plans.js";

/** Потолок памяти контейнера предпросмотра на тарифе «Премиум». */
export const PREVIEW_MEMORY_PREMIUM_MB = 2048;

/**
 * Потолок памяти контейнера предпросмотра.
 *
 * Контейнерный и hybrid-предпросмотр доступны только на «Премиуме». Ему нужен запас
 * не меньше 2 ГБ: SSR-фреймворки (например, Expo-web) не помещаются в 512–1024 МБ.
 * Остальные тарифы сохраняют базовый лимит песочницы, а уже больший лимит не уменьшается.
 */
export function previewMemoryMb(baseMb: number, plan: PlanId): number {
  if (plan !== "team") return baseMb;
  return Math.max(baseMb, PREVIEW_MEMORY_PREMIUM_MB);
}
