import type { FastifyInstance, FastifyReply } from "fastify";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import {
  companyBillingSettingsSchema,
  companyCreditsGrantSchema,
  companyInvoiceConfirmSchema,
  companyInvoiceParamsSchema,
  companyInvoiceReceiptSchema,
  companyOrgExtendSchema,
  companyOrgParamsSchema,
  confirmCompanyInvoiceAction,
  extendCompanyAccessAction,
  grantCompanyCreditsAction,
  saveCompanySettingsAction,
  setCompanyReceiptAction,
} from "../organizations/admin-actions.js";
import { BillingError } from "../organizations/billing.js";
import { ownerConsoleData } from "../organizations/owner-console.js";

/**
 * Оплата компаний для удалённой админки (Expo / Electron): только Bearer-токен,
 * без cookie и без проверки Origin. Действия те же, что в веб-кабинете владельца:
 * реквизиты продавца, тарифы, подтверждение оплаты и акт, чек, ручное продление.
 */

function refusal(reply: FastifyReply, error: unknown) {
  if (error instanceof BillingError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
  throw error;
}

export async function registerAdminCompanyBillingRoutes(app: FastifyInstance) {
  app.get("/api/admin/company-billing", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    return { ...(await ownerConsoleData()) };
  });

  app.put("/api/admin/company-billing/settings", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const parsed = companyBillingSettingsSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте реквизиты и тарифы", code: "COMPANY_BILLING_INVALID" });
    await saveCompanySettingsAction(parsed.data, { id: auth.admin.id, email: auth.admin.email }, "admin", request.ip);
    return { ok: true, ...(await ownerConsoleData()) };
  });

  app.post("/api/admin/company-billing/organizations/:orgId/invoices/:invoiceId/confirm", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const params = companyInvoiceParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес запроса", code: "COMPANY_BILLING_INVALID" });
    const body = companyInvoiceConfirmSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? "Проверьте данные оплаты", code: "COMPANY_BILLING_INVALID" });
    try {
      const result = await confirmCompanyInvoiceAction(params.data.orgId, params.data.invoiceId, body.data, { id: auth.admin.id, email: auth.admin.email }, "admin", request.ip);
      return { ok: true, alreadyPaid: result.alreadyPaid, invoice: result.invoice, ...(await ownerConsoleData()) };
    } catch (error) {
      return refusal(reply, error);
    }
  });

  app.post("/api/admin/company-billing/organizations/:orgId/invoices/:invoiceId/receipt", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const params = companyInvoiceParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес запроса", code: "COMPANY_BILLING_INVALID" });
    const body = companyInvoiceReceiptSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? "Укажите номер чека", code: "COMPANY_BILLING_INVALID" });
    try {
      const invoice = await setCompanyReceiptAction(params.data.orgId, params.data.invoiceId, body.data, { id: auth.admin.id, email: auth.admin.email }, "admin", request.ip);
      return { ok: true, invoice, ...(await ownerConsoleData()) };
    } catch (error) {
      return refusal(reply, error);
    }
  });

  app.post("/api/admin/company-billing/organizations/:orgId/credits", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const params = companyOrgParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес запроса", code: "COMPANY_BILLING_INVALID" });
    const body = companyCreditsGrantSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? "Проверьте число кредитов", code: "COMPANY_BILLING_INVALID" });
    try {
      const result = await grantCompanyCreditsAction(params.data.orgId, body.data, { id: auth.admin.id, email: auth.admin.email }, "admin", request.ip);
      return { ok: true, balance: result.balance, credits: result.credits, ...(await ownerConsoleData()) };
    } catch (error) {
      return refusal(reply, error);
    }
  });

  app.post("/api/admin/company-billing/organizations/:orgId/extend", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const params = companyOrgParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес запроса", code: "COMPANY_BILLING_INVALID" });
    const body = companyOrgExtendSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? "Проверьте срок продления", code: "COMPANY_BILLING_INVALID" });
    try {
      const org = await extendCompanyAccessAction(params.data.orgId, body.data, { id: auth.admin.id, email: auth.admin.email }, "admin", request.ip);
      return { ok: true, organization: org, ...(await ownerConsoleData()) };
    } catch (error) {
      return refusal(reply, error);
    }
  });
}
