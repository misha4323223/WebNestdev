import { z } from "zod";
import { getPlatformEnv, savePlatformEnv } from "../platform/platform-env.js";

/**
 * Размер реферальной награды: меняется из внешней админки, без выкатки.
 *
 * Значение живёт в шифрованном хранилище платформы рядом с настройками докупки кредитов. Пока
 * админ ничего не сохранял, работают переменные окружения `REFERRAL_INVITER_CREDITS` и
 * `REFERRAL_INVITED_CREDITS` (по умолчанию 500 и 500). Сохранённое значение главнее окружения:
 * иначе правка из админки молча проигрывала бы старой переменной в compose-файле.
 *
 * Новые платежи считаются по новому числу сразу после сохранения. Уже начисленные кредиты не
 * пересчитываются: журнал `credit_ledger` — это факт, а не текущая цена.
 */
export const REFERRAL_SETTINGS_ENV = "REFERRAL_SETTINGS";
export const REFERRAL_SETTINGS_VERSION = 1;
export const MAX_REFERRAL_CREDITS = 1_000_000;

export type ReferralSettings = {
  version: typeof REFERRAL_SETTINGS_VERSION;
  /** Сколько получает пригласивший после первой оплаты приглашённого. */
  inviterCredits: number;
  /** Сколько получает приглашённый вместе с первой оплатой. */
  invitedCredits: number;
};

export type PublicReferralSettings = {
  inviterCredits: number;
  invitedCredits: number;
};

function envCredits(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : fallback;
}

/** Значения по умолчанию: окружение, затем 500 каждой стороне. */
export function defaultReferralSettings(): ReferralSettings {
  return {
    version: REFERRAL_SETTINGS_VERSION,
    inviterCredits: envCredits("REFERRAL_INVITER_CREDITS", 500),
    invitedCredits: envCredits("REFERRAL_INVITED_CREDITS", 500),
  };
}

function creditsInRange(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= MAX_REFERRAL_CREDITS ? number : fallback;
}

/** Испорченное значение не должно ломать награду: каждая сторона отдельно возвращается к норме. */
function normalizeSettings(raw: unknown): ReferralSettings {
  const fallback = defaultReferralSettings();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const value = raw as Record<string, unknown>;
  return {
    version: REFERRAL_SETTINGS_VERSION,
    inviterCredits: creditsInRange(value.inviterCredits, fallback.inviterCredits),
    invitedCredits: creditsInRange(value.invitedCredits, fallback.invitedCredits),
  };
}

let cachedRaw: string | null | undefined;
let cached: ReferralSettings | null = null;

function readSettings(): ReferralSettings {
  const raw = (getPlatformEnv(REFERRAL_SETTINGS_ENV) ?? "").trim();
  // Без сохранённого значения каждый вызов считает окружение заново: переменные меняются без
  // перезапуска, и кэш по пустой строке показывал бы старое число.
  if (!raw) {
    cached = null;
    cachedRaw = undefined;
    return defaultReferralSettings();
  }
  if (cached && raw === cachedRaw) return cached;
  cachedRaw = raw;
  try {
    cached = normalizeSettings(JSON.parse(raw));
  } catch {
    // Опечатка в JSON не должна превращать оплату в 500: работают значения по умолчанию.
    cached = defaultReferralSettings();
  }
  return cached;
}

export function referralSettings(): ReferralSettings {
  return { ...readSettings() };
}

export function publicReferralSettings(): PublicReferralSettings {
  const settings = readSettings();
  return { inviterCredits: settings.inviterCredits, invitedCredits: settings.invitedCredits };
}

export const referralSettingsPatchSchema = z.object({
  inviterCredits: z.coerce.number().int("Кредиты пригласившему — целое число")
    .min(0, "Кредиты не могут быть отрицательными")
    .max(MAX_REFERRAL_CREDITS, "Слишком много кредитов")
    .optional(),
  invitedCredits: z.coerce.number().int("Кредиты приглашённому — целое число")
    .min(0, "Кредиты не могут быть отрицательными")
    .max(MAX_REFERRAL_CREDITS, "Слишком много кредитов")
    .optional(),
}).strict().refine(value => Object.keys(value).length > 0, "Передайте хотя бы одно поле");

export type ReferralSettingsPatch = z.infer<typeof referralSettingsPatchSchema>;

/**
 * Сохранение полного набора после слияния с текущим. `savePlatformEnv` обновляет кэш процесса,
 * поэтому следующая оплата сразу считается по новому числу.
 */
export async function saveReferralSettings(settings: ReferralSettings): Promise<void> {
  const normalized = normalizeSettings(settings);
  const result = await savePlatformEnv({
    [REFERRAL_SETTINGS_ENV]: JSON.stringify(normalized),
  });
  const skipped = result.skipped.find(item => item.name === REFERRAL_SETTINGS_ENV);
  if (skipped) throw new Error(skipped.message);
}
