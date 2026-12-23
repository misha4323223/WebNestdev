import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Оплата компаний из удалённой админки: Bearer-токен, реквизиты продавца, тарифы,
 * счёт, «Я оплатил», подтверждение с актом, чек и ручное продление.
 */
process.env.WEBNESTDEV_STORAGE = "json";
const root = await mkdtemp(path.join(tmpdir(), "admin-company-billing-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const Fastify = (await import("fastify")).default;
const { registerAdminCompanyBillingRoutes } = await import("./admin-company-billing.js");
const { createAdmin, createAdminSession } = await import("../admin/admin-store.js");
const { createOrganization, listOrgAudit, updateOrganizationBilling } = await import("../organizations/store.js");
const { claimCompanyInvoice, createCompanyInvoice } = await import("../organizations/billing.js");

const app = Fastify();
await registerAdminCompanyBillingRoutes(app);
await app.ready();

const admin = await createAdmin("billing-admin@example.test", "correct-horse-battery");
const session = await createAdminSession(admin.id);
const auth = { authorization: "Bearer " + session.token };

const org = await createOrganization({ name: "ООО «Ромашка»", userId: "user-owner" });
const buyer = { id: "user-owner", email: "owner@example.test" };

test.after(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

test("без сессии администратора оплата компаний недоступна", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/company-billing" });
  assert.equal(response.statusCode, 401);
});

test("GET отдаёт настройки, реквизиты продавца и пояснение об их источнике", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/company-billing", headers: auth });
  assert.equal(response.statusCode, 200);
  const body = response.json() as {
    sellerReady: boolean;
    sellerDefaults: { fullName: string; inn: string; bankName: string; bik: string; correspondentAccount: string; settlementAccount: string };
    sellerSourceNote: string;
    organizations: Array<{
      organization: { id: string; name: string };
      billing: { status: string; seats: number; level: string; creditsPerMonth: number; projectsLimit: number };
      usage: { level: string; seatLimit: number | null; included: { sso: boolean; auditLog: boolean; prioritySupport: boolean; storageBytes: number } };
    }>;
    settings: { plans: unknown[] };
  };
  assert.equal(body.sellerReady, true, "банковские реквизиты уже заполнены владельцем");
  assert.equal(body.sellerDefaults.fullName, "Пимашин Михаил Игоревич");
  assert.equal(body.sellerDefaults.inn, "711612442203");
  assert.equal(body.sellerDefaults.bankName, "ТУЛЬСКОЕ ОТДЕЛЕНИЕ N8604 ПАО СБЕРБАНК");
  assert.equal(body.sellerDefaults.bik, "047003608");
  assert.equal(body.sellerDefaults.correspondentAccount, "30101810300000000608");
  assert.equal(body.sellerDefaults.settlementAccount, "40817810766210031760");
  assert.match(body.sellerSourceNote, /юридических документов/);
  assert.match(body.sellerSourceNote, /владелец/);
  assert.ok(body.organizations.some(item => item.organization.id === org.id));
  const pilotView = body.organizations.find(item => item.organization.id === org.id);
  assert.equal(pilotView?.usage.level, "pro", "новая компания на пилоте идёт на уровне «Плюс»");
  assert.equal(pilotView?.usage.seatLimit, 5);
  assert.equal(pilotView?.billing.seats, 5);
  assert.equal(pilotView?.usage.included.sso, false);
  assert.equal(pilotView?.usage.included.auditLog, false);
  assert.equal(pilotView?.usage.included.prioritySupport, false);
  assert.equal((pilotView?.usage.included.storageBytes ?? 0) > 0, true);
});

test("PUT сохраняет реквизиты продавца, тариф и льготные дни", async () => {
  const response = await app.inject({
    method: "PUT",
    url: "/api/admin/company-billing/settings",
    headers: { ...auth, "content-type": "application/json" },
    payload: {
      seller: {
        fullName: "Пимашин Михаил Игоревич",
        inn: "711612442203",
        statusText: "Самозанятый (налог на профессиональный доход)",
        address: "Тульская обл., г. Донской",
        bankName: "Тест-Банк",
        bik: "044525974",
        correspondentAccount: "30101810145250000974",
        settlementAccount: "40802810900000000001",
        email: "nestdev@mail.ru",
        phone: "+7 953 181-41-36",
        vatNote: "НДС не облагается (НПД)",
      },
      plans: [{
        id: "plus",
        name: "Плюс",
        description: "Для команды",
        monthlyPriceRub: 990,
        yearlyPriceRub: 9900,
        seats: 10,
        projects: 6,
        active: true,
      }, {
        id: "corp",
        name: "Интерпрайз",
        description: "Для компаний",
        monthlyPriceRub: 4990,
        yearlyPriceRub: 49900,
        seats: 1,
        projects: 0,
        level: "enterprise",
        active: true,
      }],
      graceDays: 4,
    },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json() as {
    ok: boolean;
    sellerReady: boolean;
    settings: { graceDays: number; plans: Array<{ id: string; monthlyPriceRub: number; level?: string; creditsPerMonth?: number; seats?: number }> };
  };
  assert.equal(body.ok, true);
  assert.equal(body.sellerReady, true);
  assert.equal(body.settings.graceDays, 4);
  assert.equal(body.settings.plans[0]?.id, "plus");
  assert.equal(body.settings.plans[0]?.monthlyPriceRub, 990);
  assert.equal(body.settings.plans[0]?.level, "pro", "без уровня тариф остаётся на «Плюсе»");
  assert.equal(body.settings.plans[1]?.id, "corp");
  assert.equal(body.settings.plans[1]?.level, "enterprise");
  assert.equal(body.settings.plans[1]?.creditsPerMonth, 32_000, "уровень enterprise даёт пул 32 000 кредитов");

  const badLevel = await app.inject({
    method: "PUT",
    url: "/api/admin/company-billing/settings",
    headers: { ...auth, "content-type": "application/json" },
    payload: { plans: [{ id: "gold", name: "Голд", monthlyPriceRub: 100, yearlyPriceRub: 1000, seats: 1, projects: 0, level: "gold", active: true }] },
  });
  assert.equal(badLevel.statusCode, 400, "неизвестный уровень тарифа отклоняется");

  const invalid = await app.inject({
    method: "PUT",
    url: "/api/admin/company-billing/settings",
    headers: { ...auth, "content-type": "application/json" },
    payload: { seller: { fullName: "Тест", bik: "123" } },
  });
  assert.equal(invalid.statusCode, 400);
});

test("снимок админки показывает компанию уровня enterprise без лимита мест", async () => {
  try {
    await updateOrganizationBilling(org.id, {
      billingPlanId: "corp", billingPeriod: "month", billingSeats: 5, paidUntil: org.paidUntil,
    });
    const response = await app.inject({ method: "GET", url: "/api/admin/company-billing", headers: auth });
    assert.equal(response.statusCode, 200);
    const body = response.json() as {
      publicPlans: Array<{ id: string; level: string; creditsPerMonth: number }>;
      organizations: Array<{
        organization: { id: string };
        billing: { level: string; seats: number; creditsPerMonth: number; projectsLimit: number };
        usage: {
          level: string;
          seatLimit: number | null;
          included: { levelName: string; storageBytes: number; sso: boolean; auditLog: boolean; prioritySupport: boolean };
        };
      }>;
    };
    const corpPlan = body.publicPlans.find(plan => plan.id === "corp");
    assert.equal(corpPlan?.level, "enterprise");
    assert.equal(corpPlan?.creditsPerMonth, 32_000);
    const view = body.organizations.find(item => item.organization.id === org.id);
    assert.equal(view?.billing.level, "enterprise");
    assert.equal(view?.billing.seats, 0, "0 в API значит «без ограничения мест»");
    assert.equal(view?.billing.creditsPerMonth, 32_000);
    assert.equal(view?.usage.level, "enterprise");
    assert.equal(view?.usage.seatLimit, null, "в кабинете владельца места без ограничения");
    assert.equal(view?.usage.included.levelName, "Интерпрайз");
    assert.equal(view?.usage.included.storageBytes, 53_687_091_200);
    assert.equal(view?.usage.included.sso, true);
    assert.equal(view?.usage.included.auditLog, true);
    assert.equal(view?.usage.included.prioritySupport, true);
  } finally {
    await updateOrganizationBilling(org.id, {
      billingPlanId: "pilot", billingPeriod: "pilot", billingSeats: 5, paidUntil: org.paidUntil,
    });
  }
});

test("компания выставляет счёт и нажимает «Я оплатил», админка подтверждает оплату и видит акт", async () => {
  const invoice = await createCompanyInvoice(org, {
    planId: "plus",
    period: "month",
    legalName: "ООО «Ромашка»",
    inn: "7701234567",
    kpp: "770101001",
    buyerAddress: "Москва, ул. Тестовая, 1",
    buyerSignatory: "Генеральный директор Иванов И. И.",
    actor: buyer,
  });
  assert.equal(invoice.amountRub, 990);

  const claimed = await claimCompanyInvoice(org.id, invoice.id, buyer);
  assert.ok(claimed.paymentClaimedAt);

  const confirmed = await app.inject({
    method: "POST",
    url: `/api/admin/company-billing/organizations/${org.id}/invoices/${invoice.id}/confirm`,
    headers: { ...auth, "content-type": "application/json" },
    payload: { paymentReference: "п/п № 42 от 22.12.2026" },
  });
  assert.equal(confirmed.statusCode, 200);
  const body = confirmed.json() as {
    ok: boolean;
    alreadyPaid: boolean;
    invoice: { status: string; actNumber: string; paymentReference: string };
    organizations: Array<{ organization: { id: string; paidUntil: string | null; billingPlanId: string } }>;
  };
  assert.equal(body.ok, true);
  assert.equal(body.alreadyPaid, false);
  assert.equal(body.invoice.status, "paid");
  assert.ok(body.invoice.actNumber);
  assert.equal(body.invoice.paymentReference, "п/п № 42 от 22.12.2026");
  const updated = body.organizations.find(item => item.organization.id === org.id)?.organization;
  assert.equal(updated?.billingPlanId, "plus");
  assert.ok(updated?.paidUntil && Date.parse(updated.paidUntil) > Date.parse(org.paidUntil ?? ""), "срок продлён от пробного периода");

  const again = await app.inject({
    method: "POST",
    url: `/api/admin/company-billing/organizations/${org.id}/invoices/${invoice.id}/confirm`,
    headers: { ...auth, "content-type": "application/json" },
    payload: {},
  });
  assert.equal(again.statusCode, 200);
  assert.equal((again.json() as { alreadyPaid: boolean }).alreadyPaid, true, "повторное подтверждение идемпотентно");

  const unknown = await app.inject({
    method: "POST",
    url: `/api/admin/company-billing/organizations/${org.id}/invoices/inv_missing/confirm`,
    headers: { ...auth, "content-type": "application/json" },
    payload: {},
  });
  assert.equal(unknown.statusCode, 404);
  assert.equal((unknown.json() as { code: string }).code, "INVOICE_NOT_FOUND");
});

test("чек сохраняется, короткий номер отклоняется", async () => {
  const list = await app.inject({ method: "GET", url: "/api/admin/company-billing", headers: auth });
  const orgView = (list.json() as { organizations: Array<{ organization: { id: string }; invoices: Array<{ id: string }> }> }).organizations.find(item => item.organization.id === org.id);
  const invoiceId = orgView?.invoices[0]?.id;
  assert.ok(invoiceId);

  const saved = await app.inject({
    method: "POST",
    url: `/api/admin/company-billing/organizations/${org.id}/invoices/${invoiceId}/receipt`,
    headers: { ...auth, "content-type": "application/json" },
    payload: { receiptNumber: "ЧЕК-2026-001" },
  });
  assert.equal(saved.statusCode, 200);
  const body = saved.json() as { ok: boolean; invoice: { receiptNumber: string; receiptIssuedAt: string | null } };
  assert.equal(body.ok, true);
  assert.equal(body.invoice.receiptNumber, "ЧЕК-2026-001");
  assert.ok(body.invoice.receiptIssuedAt);

  const bad = await app.inject({
    method: "POST",
    url: `/api/admin/company-billing/organizations/${org.id}/invoices/${invoiceId}/receipt`,
    headers: { ...auth, "content-type": "application/json" },
    payload: { receiptNumber: "1" },
  });
  assert.equal(bad.statusCode, 400);
});

test("ручное продление меняет срок, плохие дни отклоняются, журнал пишет действия админа", async () => {
  const before = await app.inject({ method: "GET", url: "/api/admin/company-billing", headers: auth });
  const paidUntilBefore = (before.json() as { organizations: Array<{ organization: { id: string; paidUntil: string | null } }> }).organizations.find(item => item.organization.id === org.id)?.organization.paidUntil;
  assert.ok(paidUntilBefore);

  const extended = await app.inject({
    method: "POST",
    url: `/api/admin/company-billing/organizations/${org.id}/extend`,
    headers: { ...auth, "content-type": "application/json" },
    payload: { days: 5, note: "Бонус за задержку" },
  });
  assert.equal(extended.statusCode, 200);
  const body = extended.json() as { ok: boolean; organization: { paidUntil: string | null } };
  assert.equal(body.ok, true);
  assert.ok(body.organization.paidUntil && Date.parse(body.organization.paidUntil) > Date.parse(paidUntilBefore));

  const bad = await app.inject({
    method: "POST",
    url: `/api/admin/company-billing/organizations/${org.id}/extend`,
    headers: { ...auth, "content-type": "application/json" },
    payload: { days: 0 },
  });
  assert.equal(bad.statusCode, 400);

  const audit = await listOrgAudit(org.id, 50);
  const actions = audit.map(entry => entry.action);
  assert.ok(actions.includes("invoice.paid"));
  assert.ok(actions.includes("invoice.receipt"));
  assert.ok(actions.includes("billing.extended"));
});
