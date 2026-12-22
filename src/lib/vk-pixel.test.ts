import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type TmrRecord = Record<string, unknown>;

const PIXEL_ID = "49431843";
const originalPush = window.history.pushState;
const originalReplace = window.history.replaceState;

function freshVkPixel() {
  vi.resetModules();
  return import("./vk-pixel");
}

function queued(): TmrRecord[] {
  return ((window as unknown as { _tmr?: TmrRecord[] })._tmr ?? []) as TmrRecord[];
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

describe("Пиксель VK Рекламы", () => {
  beforeEach(() => {
    localStorage.clear();
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    delete (window as unknown as { _tmr?: unknown })._tmr;
    window.history.pushState = originalPush;
    window.history.replaceState = originalReplace;
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("до согласия не загружается, после «Аналитики» шлёт просмотр и цели с суммой", async () => {
    const vk = await freshVkPixel();
    const stopListening = vk.startVkPixelWithConsent();

    expect(document.querySelector('script[src*="top-fwz1.mail.ru"]')).toBeNull();
    expect((window as unknown as { _tmr?: unknown })._tmr).toBeUndefined();

    window.dispatchEvent(new CustomEvent("webnestdev:cookie-consent", { detail: { analytics: true } }));

    const script = document.querySelector('script[src="https://top-fwz1.mail.ru/js/code.js"]');
    expect(script).not.toBeNull();
    expect(queued()[0]).toMatchObject({ id: PIXEL_ID, type: "pageView" });

    vk.sendVkGoal("signup");
    vk.sendVkGoal("payment_success", 490);
    const goals = queued().filter(item => item.type === "reachGoal");
    expect(goals[0]).toMatchObject({ id: PIXEL_ID, goal: "signup" });
    expect(goals[1]).toMatchObject({ id: PIXEL_ID, goal: "payment_success", value: 490 });

    stopListening();
  });

  it("считает SPA-переходы и выключается при отзыве согласия", async () => {
    setAnalyticsConsent(true);
    document.cookie = "tmr_lvid=test; path=/";
    document.cookie = "webnestdev_session=keep; path=/";
    const vk = await freshVkPixel();
    const stopListening = vk.startVkPixelWithConsent();

    const viewsBefore = queued().filter(item => item.type === "pageView").length;
    window.history.pushState({}, "", "/blog");
    await vi.advanceTimersByTimeAsync(200);
    const views = queued().filter(item => item.type === "pageView");
    expect(views.length).toBe(viewsBefore + 1);
    expect(String(views.at(-1)?.url)).toContain("/blog");

    window.dispatchEvent(new CustomEvent("webnestdev:cookie-consent", { detail: { analytics: false } }));
    const before = queued().length;
    vk.sendVkGoal("login");
    window.history.pushState({}, "", "/pricing");
    await vi.advanceTimersByTimeAsync(200);
    expect(queued().length).toBe(before);
    expect(document.cookie).not.toContain("tmr_lvid");
    expect(document.cookie).toContain("webnestdev_session");

    stopListening();
  });
});
