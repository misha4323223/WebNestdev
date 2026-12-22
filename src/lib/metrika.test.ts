import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type YmCall = unknown[];
type TestYm = ((...args: unknown[]) => void) & { a?: YmCall[] };

const COUNTER_ID = 115268965;
const originalPush = window.history.pushState;
const originalReplace = window.history.replaceState;

function freshMetrika() {
  vi.resetModules();
  return import("./metrika");
}

function queued(): YmCall[] {
  return ((window as unknown as { ym?: TestYm }).ym?.a ?? []) as YmCall[];
}

function setAnalyticsConsent(analytics: boolean) {
  localStorage.setItem(
    "webnestdev.cookieConsent",
    JSON.stringify({
      version: 1,
      necessary: true,
      analytics,
      functional: false,
      decidedAt: new Date().toISOString(),
    }),
  );
}

describe("Яндекс Метрика", () => {
  beforeEach(() => {
    localStorage.clear();
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    delete (window as unknown as { ym?: unknown }).ym;
    window.history.pushState = originalPush;
    window.history.replaceState = originalReplace;
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("до согласия не загружает счётчик, а после «Аналитики» включает его и шлёт просмотр", async () => {
    const metrika = await freshMetrika();
    const stopListening = metrika.startMetrikaWithConsent();

    expect(document.querySelector('script[src*="mc.yandex.ru"]')).toBeNull();
    expect((window as unknown as { ym?: unknown }).ym).toBeUndefined();

    window.dispatchEvent(new CustomEvent("webnestdev:cookie-consent", { detail: { analytics: true } }));

    const script = document.querySelector('script[src="https://mc.yandex.ru/metrika/tag.js?id=115268965"]');
    expect(script).not.toBeNull();
    const calls = queued();
    const init = calls.find(call => call[1] === "init");
    expect(init?.[0]).toBe(COUNTER_ID);
    expect(init?.[2]).toMatchObject({ defer: true, webvisor: true, clickmap: true, trackLinks: true });
    const hit = calls.find(call => call[1] === "hit");
    expect(hit?.[0]).toBe(COUNTER_ID);
    expect(String(hit?.[2])).toContain(window.location.origin);

    stopListening();
  });

  it("считает SPA-переходы, закрывает поля ввода от Вебвизора и выключается при отзыве согласия", async () => {
    setAnalyticsConsent(true);
    document.body.innerHTML = '<input id="email" type="email"><textarea id="message"></textarea>';
    const metrika = await freshMetrika();
    const stopListening = metrika.startMetrikaWithConsent();

    expect(document.getElementById("email")?.classList.contains("ym-disable-keys")).toBe(true);
    expect(document.getElementById("message")?.classList.contains("ym-disable-keys")).toBe(true);

    const hitsBefore = queued().filter(call => call[1] === "hit").length;
    window.history.pushState({}, "", "/blog");
    await vi.advanceTimersByTimeAsync(200);
    const hits = queued().filter(call => call[1] === "hit");
    expect(hits.length).toBe(hitsBefore + 1);
    expect(String(hits.at(-1)?.[2])).toContain("/blog");

    // Поле, которое React добавил после загрузки страницы, тоже закрывается.
    const lateInput = document.createElement("input");
    document.body.appendChild(lateInput);
    await vi.advanceTimersByTimeAsync(0);
    expect(lateInput.classList.contains("ym-disable-keys")).toBe(true);

    // Повторный replaceState с тем же адресом не создаёт лишний просмотр.
    window.history.replaceState({}, "", "/blog");
    await vi.advanceTimersByTimeAsync(200);
    expect(queued().filter(call => call[1] === "hit").length).toBe(hits.length);

    window.dispatchEvent(new CustomEvent("webnestdev:cookie-consent", { detail: { analytics: false } }));
    expect(queued().some(call => call[1] === "destruct")).toBe(true);

    stopListening();
  });

  it("отправляет цели только при включённой аналитике и передаёт сумму оплаты", async () => {
    const metrika = await freshMetrika();
    const stopListening = metrika.startMetrikaWithConsent();

    metrika.reachGoal("signup");
    metrika.trackPaymentSuccess(490);
    expect(queued().length).toBe(0);

    window.dispatchEvent(new CustomEvent("webnestdev:cookie-consent", { detail: { analytics: true } }));
    metrika.reachGoal("signup");
    metrika.trackPaymentSuccess(490);
    const calls = queued();
    expect(calls.some(call => call[1] === "reachGoal" && call[2] === "signup")).toBe(true);
    const paid = calls.find(call => call[1] === "reachGoal" && call[2] === "payment_success");
    expect(paid?.[3]).toEqual({ order_price: 490, currency: "RUB" });

    window.dispatchEvent(new CustomEvent("webnestdev:cookie-consent", { detail: { analytics: false } }));
    const before = queued().length;
    metrika.reachGoal("login");
    expect(queued().length).toBe(before);

    stopListening();
  });
});
