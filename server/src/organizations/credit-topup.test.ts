import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Докупка кредитов компании: счёт на кредиты, подтверждение оплаты,
 * зачисление на subject компании и защита от повторного начисления.
 */
process.env.WEBNESTDEV_STORAGE = "json";
const root = await mkdtemp(path.join(tmpdir(), "org-credit-topup-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const { createUser } = await import("../auth/auth-store.js");
const { cancelOrgInvoice, createOrganization, listOrgAudit } = await import("./store.js");
const { claimCompanyInvoice, companyBillingView, confirmCompanyInvoicePayment } = await import("./billing.js");
const { createCompanyCreditInvoice } = await import("./credit-topup.js");
const { getCreditBudget } = await import("../account/usage-store.js");
const { orgSubjectId } = await import("./subject.js");
const { creditPriceRub } = await import("../billing/credit-settings.js");
const { BillingError } = await import("./errors.js");

test.after(async () => {
  await rm(root, { recursive: true, force: true });
});

const owner = await createUser("credit-owner@example.test", "password-123");
const org = await createOrganization({ name: "ООО «Кредиты»", userId: owner.id });
const buyer = { id: owner.id, email: owner.email };
const buyerFields = {
  legalName: "ООО «Кредиты»",
  inn: "7701234567",
  kpp: "770101001",
  buyerAddress: "Москва, ул. Тестовая, 1",
  buyerSignatory: "Генеральный директор Иванов И. И.",
};

test("счёт на докупку кредитов начисляет кредиты и не меняет тариф", async () => {
  const credits = 10_000;
  const invoice = await createCompanyCreditInvoice(org, { credits, ...buyerFields, actor: buyer });
  assert.equal(invoice.credits, credits);
  assert.equal(invoice.planId, "credits");
  assert.equal(invoice.planName, "Кредиты NestDev");
  assert.equal(invoice.amountRub, creditPriceRub(credits));
  assert.match(invoice.description, /10\s000/);

  const view = await companyBillingView(org);
  assert.ok(view.creditTopUp.minCredits > 0);
  assert.ok(view.creditTopUp.pricePer1000Rub > 0);

  await claimCompanyInvoice(org.id, invoice.id, buyer);
  const confirmed = await confirmCompanyInvoicePayment(org.id, invoice.id, buyer);
  assert.equal(confirmed.alreadyPaid, false);
  assert.equal(confirmed.invoice.status, "paid");
  assert.ok(confirmed.invoice.actNumber);
  assert.equal(confirmed.organization.billingPlanId, org.billingPlanId, "тариф компании не меняется");
  assert.equal(confirmed.organization.paidUntil, org.paidUntil, "срок доступа не меняется");

  const subject = orgSubjectId(org.id);
  const budget = await getCreditBudget(subject, "pro");
  assert.equal(budget.purchased, credits);
  assert.equal(budget.limit, 4_000 + credits, "кредиты добавляются к месячному пулу тарифа");
  const audit = await listOrgAudit(org.id, 20);
  assert.ok(audit.some(entry => entry.action === "invoice.paid" && entry.details.credits === credits));

  const again = await confirmCompanyInvoicePayment(org.id, invoice.id, buyer);
  assert.equal(again.alreadyPaid, true);
  assert.equal((await getCreditBudget(subject, "pro")).purchased, credits, "повторное подтверждение не удваивает кредиты");
});

test("счёт на кредиты проверяет границы и отменённый счёт не оплачивается", async () => {
  await assert.rejects(
    () => createCompanyCreditInvoice(org, { credits: 1, ...buyerFields, actor: buyer }),
    (error: unknown) => error instanceof BillingError && error.code === "BAD_CREDITS",
  );

  const invoice = await createCompanyCreditInvoice(org, { credits: 5_000, ...buyerFields, actor: buyer });
  const canceled = await cancelOrgInvoice(org.id, invoice.id);
  assert.ok(canceled);
  await assert.rejects(
    () => confirmCompanyInvoicePayment(org.id, invoice.id, buyer),
    (error: unknown) => error instanceof BillingError && error.code === "INVOICE_CANCELED",
  );
});
