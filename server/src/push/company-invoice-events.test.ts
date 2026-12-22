import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_STORAGE = "json";
const root = await mkdtemp(path.join(tmpdir(), "company-invoice-push-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const {
  companyInvoiceClaimedPush,
  companyInvoiceConfirmedPush,
  notifyCompanyInvoiceClaimed,
  notifyCompanyInvoiceConfirmed,
} = await import("./events.js");

test.after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("счёт компании, отмеченный «Я оплатил», шлёт push в тему payments с маршрутом /money", () => {
  const push = companyInvoiceClaimedPush({
    invoiceId: "inv_1",
    orgName: "ООО «Ромашка»",
    invoiceNumber: "СЧ-2026-0002",
    amountRub: 990,
    planName: "Плюс",
  });
  assert.equal(push.topic, "payments");
  assert.equal(push.event, "company.invoice.claimed");
  assert.equal(push.route, "/money");
  assert.equal(push.key, "company.invoice.claimed:inv_1");
  assert.match(push.title, /ждёт проверки/);
  assert.match(push.body, /ООО «Ромашка»/);
  assert.match(push.body, /СЧ-2026-0002/);
  assert.match(push.body, /990/);
  assert.match(push.body, /Плюс/);
});

test("подтверждение оплаты шлёт push с актом и уникальным ключом", () => {
  const push = companyInvoiceConfirmedPush({
    invoiceId: "inv_1",
    orgName: "ООО «Ромашка»",
    invoiceNumber: "СЧ-2026-0002",
    amountRub: 990,
    planName: "Плюс",
    actNumber: "АКТ-2026-0001",
    paidUntil: "2027-01-22T00:00:00.000Z",
  });
  assert.equal(push.topic, "payments");
  assert.equal(push.event, "company.invoice.paid");
  assert.equal(push.route, "/money");
  assert.equal(push.key, "company.invoice.paid:inv_1");
  assert.match(push.title, /подтверждена/);
  assert.match(push.body, /АКТ-2026-0001/);
  assert.match(push.body, /СЧ-2026-0002/);
});

test("отправка push без подписок не падает", async () => {
  await notifyCompanyInvoiceClaimed({
    invoiceId: "inv_2",
    orgName: "ООО «Тест»",
    invoiceNumber: "СЧ-2026-0003",
    amountRub: 1500,
  });
  await notifyCompanyInvoiceConfirmed({
    invoiceId: "inv_2",
    orgName: "ООО «Тест»",
    invoiceNumber: "СЧ-2026-0003",
    amountRub: 1500,
    actNumber: "АКТ-2026-0002",
  });
});
