import type { FastifyInstance } from "fastify";
import { isPostgresEnabled } from "../storage/ydb.js";
import { quotaReport } from "../account/quota-report.js";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";

/**
 * Квоты аккаунтов для внешней админки: лимит токенов, израсходованное и остаток, проекты,
 * функции и место — по каждому аккаунту.
 *
 * Ответ не кэшируется: это живые числа, по которым решают, кому поднять лимит. В файловом
 * режиме отчёт честно отвечает `503`, а не пустым списком: пустой список выглядел бы как
 * «квоты всем хватает».
 */
export async function registerAdminQuotaRoutes(app: FastifyInstance) {
  app.get("/api/admin/quotas", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    if (!isPostgresEnabled()) {
      return reply.code(503).send({
        error: "Отчёт по квотам доступен только при хранении в PostgreSQL",
        code: "QUOTAS_NEED_POSTGRES",
      });
    }
    const report = await quotaReport();
    // `quotas` — тот же список под именем, которое ждёт экран «остатки квот»: поле
    // `accounts` остаётся для новых клиентов, старые читают привычный ключ.
    return { ...report, quotas: report.accounts };
  });
}
