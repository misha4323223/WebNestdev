import type { FastifyInstance } from "fastify";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { recordAudit } from "../security/audit-journal.js";
import {
  publicReferralSettings,
  referralSettings,
  referralSettingsPatchSchema,
  saveReferralSettings,
} from "../referrals/settings.js";

/**
 * Реферальная награда для внешней админки.
 *
 * Сколько кредитов получают пригласивший и приглашённый после первой оплаты. Значение хранится
 * в шифрованном хранилище платформы, поэтому меняется без выкатки. Уже начисленные кредиты не
 * пересчитываются: меняется только цена следующих приглашений.
 */
export async function registerAdminReferralRoutes(app: FastifyInstance) {
  app.get("/api/admin/billing/referrals", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    return { referrals: publicReferralSettings() };
  });

  app.post("/api/admin/billing/referrals", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const parsed = referralSettingsPatchSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте количество кредитов" });
    }
    const next = { ...referralSettings(), ...parsed.data };
    await saveReferralSettings(next);
    await recordAudit({
      action: "billing.referrals.updated",
      actorType: "admin",
      actorId: auth.admin.id,
      actorLabel: auth.admin.email,
      ip: request.ip,
      details: {
        inviterCredits: next.inviterCredits,
        invitedCredits: next.invitedCredits,
      },
    });
    return { saved: true, referrals: publicReferralSettings() };
  });
}
