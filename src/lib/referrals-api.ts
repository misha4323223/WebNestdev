import { apiJson } from "./api";

/** Рефералка глазами личного кабинета: только свои числа и условия награды. */
export type ReferralSummary = {
  code: string;
  invited: number;
  paid: number;
  creditsEarned: number;
  /** Сколько кредитов получит пригласивший после первой оплаты друга. */
  inviterCredits: number;
  /** Сколько получит сам приглашённый вместе с первой оплатой. */
  invitedCredits: number;
};

export const getReferral = () => apiJson<ReferralSummary>("/api/referrals");
