import { getBilling } from "./billing-api";
import { trackPaymentSuccess } from "./analytics";

/**
 * Цель «Оплата прошла» после возврата со страницы оплаты.
 *
 * Возврат в браузере — ещё не подтверждение денег: Robokassa открывает SuccessURL и в спорных
 * случаях, а тариф включает серверное уведомление. Поэтому цель уходит только когда в
 * `/api/billing` появился наш счёт со статусом `paid`, и сумма берётся из него же.
 * Уведомление может прийти на пару секунд позже возврата — тогда делаем несколько попыток.
 */
const TRACKED_KEY = "webnestdev.metrikaPaidInvoices";
const RETRY_DELAYS_MS = [0, 2000, 4000, 6000];

function trackedInvoices(): number[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(TRACKED_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((value): value is number => Number.isSafeInteger(value)) : [];
  } catch {
    return [];
  }
}

function rememberInvoice(invId: number): void {
  try {
    const list = trackedInvoices().filter(id => id !== invId);
    list.push(invId);
    localStorage.setItem(TRACKED_KEY, JSON.stringify(list.slice(-50)));
  } catch {
    // Хранилище недоступно: цель всё равно отправляем, защита только от повторного счёта.
  }
}

/** Возвращает true, если платёж подтверждён и цель отправлена. */
export async function trackPaidInvoice(invId: number): Promise<boolean> {
  if (!Number.isSafeInteger(invId) || invId <= 0) return false;
  if (trackedInvoices().includes(invId)) return false;

  for (const delay of RETRY_DELAYS_MS) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    try {
      const billing = await getBilling();
      const payment = (billing.payments ?? []).find(item => item.invId === invId);
      const purchase = (billing.creditPurchases ?? []).find(item => item.invId === invId);
      const record = payment ?? purchase;
      // Чужой или неизвестный счёт (например, донат) не угадываем: цель только по своим платежам.
      if (!record) return false;
      if (record.status === "pending") continue;
      if (record.status !== "paid") return false;
      rememberInvoice(invId);
      trackPaymentSuccess(record.amount, record.currency || "RUB");
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
