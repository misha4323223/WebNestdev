import { grantCredits } from "../billing/credit-store.js";
import { referralSettings } from "./settings.js";
import { markReferralRewarded, pendingReferral } from "./store.js";

/**
 * Награда за приглашение — после первой оплаты подписки.
 *
 * Порядок важен: сначала кредиты в журнал, потом отметка «награждено». Записи журнала
 * идемпотентны по id (`referral:<invId>:inviter`), поэтому повторное уведомление Робокассы или
 * падение между шагами не удваивают баланс. Отметка закрывает приглашение: следующая оплата
 * того же человека награду больше не начислит.
 */
export type ReferralReward = {
  inviterUserId: string;
  inviterCredits: number;
  invitedCredits: number;
};

export async function rewardReferralForPayment(input: {
  userId: string;
  invId: number;
  now?: Date;
}): Promise<ReferralReward | null> {
  const referral = await pendingReferral(input.userId);
  if (!referral) return null;
  const credits = referralSettings();
  const now = input.now ?? new Date();
  if (credits.inviterCredits > 0) {
    await grantCredits(referral.inviterUserId, credits.inviterCredits, "referral:" + input.invId + ":inviter", now);
  }
  if (credits.invitedCredits > 0) {
    await grantCredits(input.userId, credits.invitedCredits, "referral:" + input.invId + ":invited", now);
  }
  await markReferralRewarded(input.userId, {
    invId: input.invId,
    credits: credits.inviterCredits + credits.invitedCredits,
    now,
  });
  return {
    inviterUserId: referral.inviterUserId,
    inviterCredits: credits.inviterCredits,
    invitedCredits: credits.invitedCredits,
  };
}
