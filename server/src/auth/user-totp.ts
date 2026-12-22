import { createHmac, timingSafeEqual } from "node:crypto";
import {
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  matchRecoveryCode,
  matchTotp,
  normalizeRecoveryCode,
  otpauthUri,
} from "../admin/totp.js";
import { hmacSecret } from "../storage/secret-crypto.js";
import { deleteUserTotp, getUserTotp, saveUserTotp, type UserTotpData } from "./user-totp-store.js";

function storedRecord(
  record: NonNullable<Awaited<ReturnType<typeof getUserTotp>>>,
  patch: Partial<Pick<UserTotpData, "pendingSecret" | "secret" | "enabled" | "recoveryHashes" | "lastStep">> = {},
): UserTotpData {
  return {
    userId: record.userId,
    pendingSecret: record.pendingSecretPlain,
    secret: record.secretPlain,
    enabled: record.enabled,
    recoveryHashes: record.recoveryHashes,
    lastStep: record.lastStep,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...patch,
  };
}

/**
 * Второй фактор обычных пользователей (TOTP в приложении-аутентификаторе).
 * Коды и проверка переиспользуют проверенный модуль админки (`admin/totp.ts`),
 * здесь только сценарий аккаунта: подключение, вход по челлендж-токену и отключение.
 */

export const TOTP_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const ISSUER = "NestDev";

function challengeSignature(body: string): Buffer {
  return createHmac("sha256", hmacSecret("user-totp-challenge")).update(body, "utf8").digest();
}

export function createLoginChallenge(userId: string, now = Date.now()): string {
  const payload = { v: 1, uid: userId, exp: Math.floor((now + TOTP_CHALLENGE_TTL_MS) / 1000) };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return body + "." + challengeSignature(body).toString("base64url");
}

export function verifyLoginChallenge(token: string, now = Date.now()): string | null {
  const [body, signature] = (token ?? "").split(".");
  if (!body || !signature) return null;
  try {
    const expected = challengeSignature(body);
    const actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { v?: unknown; uid?: unknown; exp?: unknown };
    if (payload.v !== 1 || typeof payload.uid !== "string" || !payload.uid) return null;
    if (typeof payload.exp !== "number" || payload.exp * 1000 <= now) return null;
    return payload.uid;
  } catch {
    return null;
  }
}

export async function getTotpStatus(userId: string): Promise<{ enabled: boolean; pending: boolean; recoveryCodesLeft: number }> {
  const record = await getUserTotp(userId);
  if (!record) return { enabled: false, pending: false, recoveryCodesLeft: 0 };
  return {
    enabled: record.enabled,
    pending: !record.enabled && Boolean(record.pendingSecretPlain),
    recoveryCodesLeft: record.enabled ? record.recoveryHashes.length : 0,
  };
}

export async function isTotpEnabled(userId: string): Promise<boolean> {
  const record = await getUserTotp(userId);
  return Boolean(record?.enabled && record.secretPlain);
}

export async function setupTotp(userId: string, accountEmail: string): Promise<{ secret: string; otpauthUri: string }> {
  const existing = await getUserTotp(userId);
  if (existing?.enabled) {
    throw Object.assign(new Error("Двухфакторный вход уже включён."), { code: "TOTP_ALREADY_ENABLED" });
  }
  const secret = generateTotpSecret();
  const now = new Date().toISOString();
  await saveUserTotp({
    userId,
    pendingSecret: secret,
    secret: "",
    enabled: false,
    recoveryHashes: [],
    lastStep: 0,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  });
  return { secret, otpauthUri: otpauthUri({ issuer: ISSUER, account: accountEmail, secret }) };
}

export async function enableTotp(userId: string, code: string): Promise<{ recoveryCodes: string[] } | null> {
  const record = await getUserTotp(userId);
  if (!record || record.enabled || !record.pendingSecretPlain) return null;
  const match = matchTotp(record.pendingSecretPlain, code);
  if (!match) return null;
  const recoveryCodes = generateRecoveryCodes();
  await saveUserTotp(storedRecord(record, {
    pendingSecret: "",
    secret: record.pendingSecretPlain,
    enabled: true,
    recoveryHashes: recoveryCodes.map(hashRecoveryCode),
    lastStep: match.step,
  }));
  return { recoveryCodes };
}

/** Проверка кода при входе или отключении: сначала TOTP, потом одноразовый код восстановления. */
export async function verifyUserSecondFactor(userId: string, code: string): Promise<boolean> {
  const record = await getUserTotp(userId);
  if (!record?.enabled || !record.secretPlain) return false;
  const match = matchTotp(record.secretPlain, code, { afterStep: record.lastStep });
  if (match) {
    await saveUserTotp(storedRecord(record, { lastStep: match.step }));
    return true;
  }
  if (normalizeRecoveryCode(code).length >= 8) {
    const index = matchRecoveryCode(record.recoveryHashes, code);
    if (index >= 0) {
      const remaining = record.recoveryHashes.filter((_, position) => position !== index);
      await saveUserTotp(storedRecord(record, { recoveryHashes: remaining }));
      return true;
    }
  }
  return false;
}

export async function disableTotp(userId: string, code: string): Promise<boolean> {
  if (!(await verifyUserSecondFactor(userId, code))) return false;
  await deleteUserTotp(userId);
  return true;
}
