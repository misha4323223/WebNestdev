import { randomBytes } from "node:crypto";

/**
 * Реферальный код — чистые правила без базы, сети и хранилища. Размер награды живёт отдельно,
 * в `settings.ts`: его меняет админка, а не код.
 *
 * Код публичный: он стоит в ссылке, его видит приглашённый и может продиктовать другу. Поэтому,
 * в отличие от промокода, он не хешируется. Алфавит без похожих символов (`0`/`o`, `1`/`l`):
 * код переписывают вручную и диктуют голосом.
 */
export const REFERRAL_CODE_MIN_LENGTH = 4;
export const REFERRAL_CODE_MAX_LENGTH = 32;
const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** Код из ссылки: нижний регистр, без пробелов. Неверный формат — `null`, а не ошибка. */
export function normalizeReferralCode(value: string | null | undefined): string | null {
  const code = (value ?? "").trim().toLowerCase();
  if (code.length < REFERRAL_CODE_MIN_LENGTH || code.length > REFERRAL_CODE_MAX_LENGTH) return null;
  return /^[a-z0-9-]+$/.test(code) ? code : null;
}

/** Новый код. 8 символов из 31 — около 40 бит: перебор по ссылке бессмысленен. */
export function newReferralCode(bytes: Uint8Array = randomBytes(8)): string {
  let code = "";
  for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return code;
}
