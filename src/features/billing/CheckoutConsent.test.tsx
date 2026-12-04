import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CheckoutConsent, type CheckoutConsentState } from "./CheckoutConsent";

/**
 * Согласия — юридический гейт оплаты: без двух обязательных отметок кнопка неактивна,
 * автопродление отдельное и необязательное. Эти проверки фиксируют именно правила,
 * а не вёрстку.
 */
describe("CheckoutConsent", () => {
  it("не разрешает оплату без обеих обязательных отметок", () => {
    const states: CheckoutConsentState[] = [];
    render(<CheckoutConsent recurring onChange={state => states.push(state)} />);

    const [personal, terms] = screen.getAllByRole("checkbox");
    expect(states.at(-1)).toEqual({ ready: false, autoRenew: false });

    fireEvent.click(personal);
    expect(states.at(-1)).toEqual({ ready: false, autoRenew: false });

    fireEvent.click(terms);
    expect(states.at(-1)).toEqual({ ready: true, autoRenew: false });
  });

  it("включает автопродление только по третьей отдельной отметке", () => {
    const states: CheckoutConsentState[] = [];
    render(<CheckoutConsent recurring onChange={state => states.push(state)} />);

    const [personal, terms, autoRenew] = screen.getAllByRole("checkbox");
    fireEvent.click(personal);
    fireEvent.click(terms);
    fireEvent.click(autoRenew);

    expect(states.at(-1)).toEqual({ ready: true, autoRenew: true });
  });

  it("без автопродления третьей отметки нет, а текст говорит об оплате за месяц", () => {
    render(<CheckoutConsent recurring={false} onChange={() => {}} />);

    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(document.body.textContent).toContain("Оплата разовая — за один календарный месяц");
    expect(document.body.textContent).not.toContain("Отдельно согласен на автопродление");
  });

  it("для кредитов не обещает подписку", () => {
    render(<CheckoutConsent recurring={false} purpose="credits" onChange={() => {}} />);

    expect(screen.getByText(/докупки кредитов/)).toBeTruthy();
    expect(screen.getByText(/Оплата разовая — за выбранное количество кредитов/)).toBeTruthy();
  });

  it("нажатие на юридическую ссылку не ставит обязательную отметку", () => {
    render(<CheckoutConsent recurring onChange={() => {}} />);

    const [, terms] = screen.getAllByRole("checkbox") as HTMLInputElement[];
    fireEvent.click(screen.getByRole("link", { name: /публичную оферту/ }));

    expect(terms.checked).toBe(false);
  });
});
