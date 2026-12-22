import {
  reachGoal as metrikaGoal,
  reachGoalAndRedirect as metrikaGoalAndRedirect,
  trackPaymentSuccess as metrikaPaymentSuccess,
  type MetrikaGoal,
  type MetrikaGoalParams,
  startMetrikaWithConsent,
} from "./metrika";
import { sendVkGoal, startVkPixelWithConsent } from "./vk-pixel";

/**
 * Общая точка аналитики: Яндекс Метрика и пиксель VK Рекламы.
 *
 * Приложение вызывает цели отсюда, а не из загрузчиков напрямую, поэтому одно и то же
 * событие получают обе системы и идентификаторы целей в кабинетах совпадают: `signup`,
 * `login`, `project_created`, `site_published`, `checkout_started`, `payment_success`.
 * Обе системы включаются только после согласия на аналитические cookie.
 */
export type AnalyticsGoal = MetrikaGoal;
export type AnalyticsGoalParams = MetrikaGoalParams;

export function startAnalyticsWithConsent(): () => void {
  const stopMetrika = startMetrikaWithConsent();
  const stopVkPixel = startVkPixelWithConsent();
  return () => {
    stopMetrika();
    stopVkPixel();
  };
}

/** Цель уходит и в Метрику, и в VK Рекламу; без согласия оба вызова ничего не отправляют. */
export function reachGoal(goal: AnalyticsGoal, params?: AnalyticsGoalParams): void {
  metrikaGoal(goal, params);
  sendVkGoal(goal, params?.order_price);
}

/** Цель перед уходом на платёжную страницу: VK получает событие сразу, Метрика ждёт отправки. */
export function reachGoalAndRedirect(goal: AnalyticsGoal, url: string, params?: AnalyticsGoalParams): void {
  sendVkGoal(goal, params?.order_price);
  metrikaGoalAndRedirect(goal, url, params);
}

/** Оплата подтверждена сервером: Метрика получает сумму в рублях, VK — в `value`. */
export function trackPaymentSuccess(amount: number, currency = "RUB"): void {
  const value = Math.round(amount * 100) / 100;
  if (!Number.isFinite(value) || value <= 0) return;
  metrikaPaymentSuccess(value, currency);
  sendVkGoal("payment_success", value);
}
