import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/auth.js";
import { publicReferralSettings } from "../referrals/settings.js";
import { referralSummary } from "../referrals/store.js";

/**
 * Рефералка в личном кабинете: личная ссылка, сколько людей пришло и сколько оплатило.
 *
 * Пригласивший видит только свои числа — чужие аккаунты здесь не раскрываются. Сумму награды
 * сервер называет сам: интерфейс не хранит её у себя и не может показать неверные условия.
 */
export async function registerReferralRoutes(app: FastifyInstance) {
  app.get("/api/referrals", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const summary = await referralSummary(user.id);
    const credits = publicReferralSettings();
    return {
      ...summary,
      inviterCredits: credits.inviterCredits,
      invitedCredits: credits.invitedCredits,
    };
  });
}
