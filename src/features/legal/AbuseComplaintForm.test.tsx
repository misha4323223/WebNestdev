import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n/locale";
import { AbuseComplaintForm } from "./AbuseComplaintForm";

afterEach(() => {
  setLocale("ru");
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/legal/abuse");
});

describe("форма жалобы на /legal/abuse", () => {
  it("подставляет адрес страницы из ссылки и отправляет жалобу", async () => {
    window.history.replaceState({}, "", "/legal/abuse?url=https%3A%2F%2Fbad.host.nestdev.ru%2Fpage");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, complaint: { id: "complaint-123", status: "new" } }),
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<AbuseComplaintForm/>);

    const url = screen.getByLabelText("Адрес страницы или сайта *") as HTMLInputElement;
    await waitFor(() => expect(url.value).toBe("https://bad.host.nestdev.ru/page"));

    fireEvent.change(screen.getByLabelText("Что именно нарушает закон *"), {
      target: { value: "На странице размещён фишинг банка." },
    });
    fireEvent.click(screen.getByLabelText("Подтверждаю, что сообщаю о нарушении добросовестно."));
    fireEvent.click(screen.getByLabelText("Согласен на обработку персональных данных для рассмотрения жалобы."));
    fireEvent.click(screen.getByRole("button", { name: "Отправить жалобу" }));

    await waitFor(() => expect(screen.getByText("Жалоба принята")).toBeTruthy());
    expect(screen.getByText(/complaint-123/)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/api/abuse/complaints");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      url: "https://bad.host.nestdev.ru/page",
      category: "illegal-content",
      goodFaith: true,
      personalDataConsent: true,
    });
    expect(body.description).toContain("фишинг");
  });

  it("не отправляет жалобу без подтверждений и показывает ошибку", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<AbuseComplaintForm/>);

    fireEvent.change(screen.getByLabelText("Адрес страницы или сайта *"), {
      target: { value: "https://bad.host.nestdev.ru/page" },
    });
    fireEvent.change(screen.getByLabelText("Что именно нарушает закон *"), {
      target: { value: "Страница собирает данные банковских карт." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Отправить жалобу" }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("добросовестность"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("показывает ошибку сервера, если жалоба не сохранилась", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ ok: false, error: "Слишком много жалоб. Повторите позже." }),
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<AbuseComplaintForm/>);

    fireEvent.change(screen.getByLabelText("Адрес страницы или сайта *"), {
      target: { value: "https://bad.host.nestdev.ru/page" },
    });
    fireEvent.change(screen.getByLabelText("Что именно нарушает закон *"), {
      target: { value: "Страница собирает данные банковских карт." },
    });
    fireEvent.click(screen.getByLabelText("Подтверждаю, что сообщаю о нарушении добросовестно."));
    fireEvent.click(screen.getByLabelText("Согласен на обработку персональных данных для рассмотрения жалобы."));
    fireEvent.click(screen.getByRole("button", { name: "Отправить жалобу" }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Слишком много жалоб"));
  });
});
