import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireUser } from "../auth/auth.js";
import { isPlatformAdmin, platformAdminGuide, platformAdminsConfigured } from "../platform/admin.js";
import { isSameOriginRequest, sameOriginRefusal } from "../security/same-origin.js";
import { applyNoStoreToReply } from "../routes/cache-headers.js";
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
} from "./admin-actions.js";
import { BillingError } from "./billing.js";
import { ownerConsoleData } from "./owner-console.js";

/**
 * Кабинет владельца платформы для контроля оплат компаний. Доступ — тот же
 * флаг администратора платформы (`WEBNESTDEV_ADMIN_EMAILS` / `..._USER_IDS`),
 * что и у ключей: обычный владелец компании не может подтвердить себе оплату.
 * Удалённая админка использует те же действия через `/api/admin/company-billing/*`.
 */

function guard(request: FastifyRequest, reply: FastifyReply): boolean {
  applyNoStoreToReply(reply);
  if (!isSameOriginRequest(request)) {
    void reply.code(403).send({ error: sameOriginRefusal() });
    return false;
  }
  return true;
}

function refusal(reply: FastifyReply, error: unknown) {
  if (error instanceof BillingError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
  throw error;
}

export async function registerPlatformCompanyBillingRoutes(app: FastifyInstance) {
  app.get("/api/platform/company-billing", async (request, reply) => {
    if (!guard(request, reply)) return;
    const user = await requireUser(request, reply);
    if (!user) return;
    if (!isPlatformAdmin(user)) {
      return { admin: false, adminsConfigured: platformAdminsConfigured(), guide: platformAdminGuide() };
    }
    return { admin: true, ...(await ownerConsoleData()) };
  });

  app.put("/api/platform/company-billing/settings", async (request, reply) => {
    if (!guard(request, reply)) return;
    const user = await requireUser(request, reply);
    if (!user) return;
    if (!isPlatformAdmin(user)) return reply.code(403).send({ error: "Настройки оплаты компаний доступны только администратору платформы" });
    const parsed = companyBillingSettingsSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте реквизиты и тарифы" });
    await saveCompanySettingsAction(parsed.data, { id: user.id, email: user.email }, "user", request.ip);
    return { admin: true, saved: true, ...(await ownerConsoleData()) };
  });

  app.post("/api/platform/company-billing/organizations/:orgId/invoices/:invoiceId/confirm", async (request, reply) => {
    if (!guard(request, reply)) return;
    const user = await requireUser(request, reply);
    if (!user) return;
    if (!isPlatformAdmin(user)) return reply.code(403).send({ error: "Подтверждать оплату может только администратор платформы" });
    const params = companyInvoiceParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес запроса" });
    const body = companyInvoiceConfirmSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? "Проверьте данные оплаты" });
    try {
      const result = await confirmCompanyInvoiceAction(params.data.orgId, params.data.invoiceId, body.data, { id: user.id, email: user.email }, "user", request.ip);
      return { admin: true, alreadyPaid: result.alreadyPaid, invoice: result.invoice, ...(await ownerConsoleData()) };
    } catch (error) {
      return refusal(reply, error);
    }
  });

  app.post("/api/platform/company-billing/organizations/:orgId/invoices/:invoiceId/receipt", async (request, reply) => {
    if (!guard(request, reply)) return;
    const user = await requireUser(request, reply);
    if (!user) return;
    if (!isPlatformAdmin(user)) return reply.code(403).send({ error: "Вносить чек может только администратор платформы" });
    const params = companyInvoiceParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес запроса" });
    const body = companyInvoiceReceiptSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? "Укажите номер чека" });
    try {
      const invoice = await setCompanyReceiptAction(params.data.orgId, params.data.invoiceId, body.data, { id: user.id, email: user.email }, "user", request.ip);
      return { admin: true, invoice, ...(await ownerConsoleData()) };
    } catch (error) {
      return refusal(reply, error);
    }
  });

  app.post("/api/platform/company-billing/organizations/:orgId/credits", async (request, reply) => {
    if (!guard(request, reply)) return;
    const user = await requireUser(request, reply);
    if (!user) return;
    if (!isPlatformAdmin(user)) return reply.code(403).send({ error: "Начислять кредиты может только администратор платформы" });
    const params = companyOrgParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес запроса" });
    const body = companyCreditsGrantSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? "Проверьте число кредитов" });
    try {
      const result = await grantCompanyCreditsAction(params.data.orgId, body.data, { id: user.id, email: user.email }, "user", request.ip);
      return { admin: true, balance: result.balance, credits: result.credits, ...(await ownerConsoleData()) };
    } catch (error) {
      return refusal(reply, error);
    }
  });

  app.post("/api/platform/company-billing/organizations/:orgId/extend", async (request, reply) => {
    if (!guard(request, reply)) return;
    const user = await requireUser(request, reply);
    if (!user) return;
    if (!isPlatformAdmin(user)) return reply.code(403).send({ error: "Продлевать доступ может только администратор платформы" });
    const params = companyOrgParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес запроса" });
    const body = companyOrgExtendSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? "Проверьте срок продления" });
    try {
      const org = await extendCompanyAccessAction(params.data.orgId, body.data, { id: user.id, email: user.email }, "user", request.ip);
      return { admin: true, organization: org, ...(await ownerConsoleData()) };
    } catch (error) {
      return refusal(reply, error);
    }
  });
}
