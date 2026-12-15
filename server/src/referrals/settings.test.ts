import test from "node:test";
import assert from "node:assert/strict";
import { defaultReferralSettings, publicReferralSettings, referralSettingsPatchSchema } from "./settings.js";
import { PLATFORM_ENV_CATALOG } from "../platform/platform-env.js";

/** Окружение теста меняется на один вызов: значения читаются при каждом обращении. */
function withEnv(vars: Record<string, string | undefined>, action: () => void) {
  const saved: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(vars)) {
    saved[name] = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try { action(); }
  finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("REFERRAL_SETTINGS есть в каталоге хранилища, иначе сохранение из админки падает", () => {
  const entry = PLATFORM_ENV_CATALOG.find(item => item.name === "REFERRAL_SETTINGS");
  assert.ok(entry, "REFERRAL_SETTINGS должен быть в PLATFORM_ENV_CATALOG");
  assert.equal(entry.hidden, true);
});

test("награда по умолчанию — 500 кредитов каждой стороне", () => {
  withEnv({ REFERRAL_SETTINGS: undefined, REFERRAL_INVITER_CREDITS: undefined, REFERRAL_INVITED_CREDITS: undefined }, () => {
    assert.deepEqual(defaultReferralSettings(), { version: 1, inviterCredits: 500, invitedCredits: 500 });
  });
});

test("окружение задаёт базу, сохранённое значение админки главнее окружения", () => {
  withEnv({ REFERRAL_SETTINGS: undefined, REFERRAL_INVITER_CREDITS: "300", REFERRAL_INVITED_CREDITS: "200" }, () => {
    assert.deepEqual(defaultReferralSettings(), { version: 1, inviterCredits: 300, invitedCredits: 200 });
  });
  withEnv({
    REFERRAL_SETTINGS: JSON.stringify({ inviterCredits: 700, invitedCredits: 0 }),
    REFERRAL_INVITER_CREDITS: "300",
    REFERRAL_INVITED_CREDITS: "200",
  }, () => {
    assert.deepEqual(publicReferralSettings(), { inviterCredits: 700, invitedCredits: 0 });
  });
});

test("испорченное сохранённое значение возвращает награду к норме, а не ломает оплату", () => {
  withEnv({ REFERRAL_SETTINGS: "{неjson", REFERRAL_INVITER_CREDITS: "300", REFERRAL_INVITED_CREDITS: "200" }, () => {
    assert.deepEqual(publicReferralSettings(), { inviterCredits: 300, invitedCredits: 200 });
  });
  withEnv({
    REFERRAL_SETTINGS: JSON.stringify({ inviterCredits: -5, invitedCredits: 2_000_000 }),
    REFERRAL_INVITER_CREDITS: undefined,
    REFERRAL_INVITED_CREDITS: undefined,
  }, () => {
    assert.deepEqual(publicReferralSettings(), { inviterCredits: 500, invitedCredits: 500 });
  });
});

test("пустое и отрицательное число не принимаются, ноль отключает награду", () => {
  assert.equal(referralSettingsPatchSchema.safeParse({}).success, false);
  assert.equal(referralSettingsPatchSchema.safeParse({ inviterCredits: -1 }).success, false);
  assert.equal(referralSettingsPatchSchema.safeParse({ invitedCredits: 1_000_001 }).success, false);
  assert.equal(referralSettingsPatchSchema.safeParse({ unknown: 5 }).success, false);
  assert.deepEqual(referralSettingsPatchSchema.parse({ invitedCredits: 0 }), { invitedCredits: 0 });
});
