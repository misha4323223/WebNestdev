import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root = await mkdtemp(path.join(tmpdir(), "referrals-"));
process.env.WEBNESTDEV_DATA_DIR = root;

const { attributeReferral, markReferralRewarded, pendingReferral, referralCodeFor, referralSummary } = await import("./store.js");
const { rewardReferralForPayment } = await import("./reward.js");
const { creditBalance } = await import("../billing/credit-store.js");

test.after(async () => { await rm(root, { recursive: true, force: true }); });

test("код выдаётся один раз и остаётся тем же", async () => {
  const user = "referral-owner";
  const first = await referralCodeFor(user);
  assert.match(first, /^[a-z0-9]{8}$/);
  assert.equal(await referralCodeFor(user), first, "старая ссылка должна продолжать работать");
  const summary = await referralSummary(user);
  assert.deepEqual(summary, { code: first, invited: 0, paid: 0, creditsEarned: 0 });
});

test("приглашение: неизвестный код, свой код и повторная привязка не проходят", async () => {
  const inviter = "referral-inviter";
  const code = await referralCodeFor(inviter);

  assert.equal(await attributeReferral({ invitedUserId: "guest-1", code: "нетакого" }), null);
  assert.equal(await attributeReferral({ invitedUserId: inviter, code }), null, "себя пригласить нельзя");

  const first = await attributeReferral({ invitedUserId: "guest-2", code });
  assert.equal(first?.inviterUserId, inviter);
  assert.equal(first?.status, "pending");

  assert.equal(await attributeReferral({ invitedUserId: "guest-2", code }), null, "одна привязка на аккаунт");
  const again = await pendingReferral("guest-2");
  assert.equal(again?.inviterUserId, inviter);
});

test("награда начисляется после оплаты один раз и обоим", async () => {
  const saved = { inviter: process.env.REFERRAL_INVITER_CREDITS, invited: process.env.REFERRAL_INVITED_CREDITS };
  process.env.REFERRAL_INVITER_CREDITS = "300";
  process.env.REFERRAL_INVITED_CREDITS = "200";
  try {
    const inviter = "paid-inviter";
    const invited = "paid-invited";
    await attributeReferral({ invitedUserId: invited, code: await referralCodeFor(inviter) });

    const reward = await rewardReferralForPayment({ userId: invited, invId: 9001 });
    assert.deepEqual(reward, { inviterUserId: inviter, inviterCredits: 300, invitedCredits: 200 });
    assert.equal(await creditBalance(inviter), 300);
    assert.equal(await creditBalance(invited), 200);

    const repeated = await rewardReferralForPayment({ userId: invited, invId: 9001 });
    assert.equal(repeated, null, "повторное уведомление не начисляет второй раз");
    assert.equal(await creditBalance(inviter), 300);
    assert.equal(await creditBalance(invited), 200);

    const summary = await referralSummary(inviter);
    assert.equal(summary.invited, 1);
    assert.equal(summary.paid, 1);
    assert.equal(summary.creditsEarned, 500);
  } finally {
    if (saved.inviter === undefined) delete process.env.REFERRAL_INVITER_CREDITS;
    else process.env.REFERRAL_INVITER_CREDITS = saved.inviter;
    if (saved.invited === undefined) delete process.env.REFERRAL_INVITED_CREDITS;
    else process.env.REFERRAL_INVITED_CREDITS = saved.invited;
  }
});

test("следующая оплата того же аккаунта награду не повторяет", async () => {
  const inviter = "renew-inviter";
  const invited = "renew-invited";
  await attributeReferral({ invitedUserId: invited, code: await referralCodeFor(inviter) });
  assert.ok(await rewardReferralForPayment({ userId: invited, invId: 9101 }));
  assert.equal(await rewardReferralForPayment({ userId: invited, invId: 9102 }), null);
});

test("отметка «награждено» идемпотентна", async () => {
  const invited = "mark-once";
  await attributeReferral({ invitedUserId: invited, code: await referralCodeFor("mark-inviter") });
  assert.equal(await markReferralRewarded(invited, { invId: 5, credits: 10 }), true);
  assert.equal(await markReferralRewarded(invited, { invId: 6, credits: 10 }), false);
  assert.equal(await pendingReferral(invited), null);
});
