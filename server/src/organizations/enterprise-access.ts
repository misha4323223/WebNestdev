import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createNotification } from "../account/notification-store.js";
import { recordAudit } from "../security/audit-journal.js";
import {
  ENTERPRISE_ACCESS_INVITE_TTL_DAYS,
  enterpriseAccessLink,
  sendEnterpriseAccessEmail,
} from "./enterprise-access-mail.js";
import {
  createEnterpriseAccessRecord,
  findEnterpriseAccessByTokenHash,
  getEnterpriseAccessRecord,
  listEnterpriseAccessForUser,
  listEnterpriseAccessRecords,
  updateEnterpriseAccessRecord,
  type EnterpriseAccessRecord,
} from "./enterprise-access-store.js";

/**
 * Доступ к «Интерпрайзу» по почте.
 *
 * Доступ — это не тариф: он не меняет личный план аккаунта и не подключает компанию.
 * Владелец платформы указывает почту клиента, клиент получает письмо со ссылкой,
 * входит и активирует доступ. После этого ему открываются «Компании и отделы»: там он
 * сам выбирает тариф «Интерпрайз» и выставляет счёт на оплату. Тариф компании
 * включается только после подтверждения оплаты владельцем платформы.
 */

export class EnterpriseAccessError extends Error {
  constructor(message: string, readonly statusCode: number, readonly code: string) {
    super(message);
    this.name = "EnterpriseAccessError";
  }
}

export type EnterpriseAccessActor = { id: string; email: string; ip?: string; actorType?: "user" | "admin" };

export type EnterpriseAccessView = Omit<EnterpriseAccessRecord, "tokenHash"> & {
  /** Ссылка-приглашение истекла, а вход ещё не выполнен. */
  inviteExpired: boolean;
  /** Доступ активирован и действует. */
  active: boolean;
};

export type EnterpriseAccessState = { active: boolean; until: string | null };

export type EnterpriseAccessMailer = typeof sendEnterpriseAccessEmail;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEnterpriseEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function hashEnterpriseAccessToken(token: string): string {
  return createHash("sha256").update(token.trim(), "utf8").digest("hex");
}

function newToken(): string {
  return randomBytes(24).toString("base64url");
}

function inviteExpiresAt(now: Date): string {
  return new Date(now.getTime() + ENTERPRISE_ACCESS_INVITE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

function isActive(record: EnterpriseAccessRecord, now: Date): boolean {
  if (record.status !== "accepted") return false;
  if (!record.accessUntil) return true;
  return Date.parse(record.accessUntil) > now.getTime();
}

export function toEnterpriseAccessView(record: EnterpriseAccessRecord, now = new Date()): EnterpriseAccessView {
  const { tokenHash: _tokenHash, ...rest } = record;
  return {
    ...rest,
    inviteExpired: record.status === "pending" && Date.parse(record.expiresAt) <= now.getTime(),
    active: isActive(record, now),
  };
}

export async function listEnterpriseAccess(now = new Date()): Promise<EnterpriseAccessView[]> {
  const records = await listEnterpriseAccessRecords();
  return records.map(record => toEnterpriseAccessView(record, now));
}

/** Активен ли доступ у пользователя: по его id или по почте аккаунта. */
export async function enterpriseAccessStatus(userId: string, email?: string, now = new Date()): Promise<EnterpriseAccessState> {
  const records = await listEnterpriseAccessForUser(userId, email);
  const active = records.filter(record => isActive(record, now));
  if (active.length === 0) return { active: false, until: null };
  const until = active.map(record => record.accessUntil).filter((value): value is string => Boolean(value)).sort()[0] ?? null;
  return { active: true, until };
}

export async function hasActiveEnterpriseAccess(userId: string, email?: string, now = new Date()): Promise<boolean> {
  return (await enterpriseAccessStatus(userId, email, now)).active;
}

export async function listUserEnterpriseAccess(userId: string, email?: string, now = new Date()): Promise<EnterpriseAccessView[]> {
  const records = await listEnterpriseAccessForUser(userId, email);
  return records.map(record => toEnterpriseAccessView(record, now));
}

export type SendEnterpriseAccessInput = {
  email: string;
  note?: string;
  baseUrl: string;
  actor: EnterpriseAccessActor;
  now?: Date;
  mailer?: EnterpriseAccessMailer;
};

export type EnterpriseAccessInviteResult = {
  ok: true;
  item: EnterpriseAccessView;
  link: string;
  emailSent: true;
  items: EnterpriseAccessView[];
};

/**
 * Выдать доступ по почте или отправить письмо заново, если приглашение ещё не принято.
 * Запись сохраняется до отправки письма: если почта не настроена, владелец видит
 * ошибку и может отправить ссылку ещё раз, когда почта заработает.
 */
export async function sendEnterpriseAccessInvite(input: SendEnterpriseAccessInput): Promise<EnterpriseAccessInviteResult> {
  const email = normalizeEnterpriseEmail(input.email);
  if (!EMAIL_PATTERN.test(email)) {
    throw new EnterpriseAccessError("Укажите почту клиента.", 400, "INVALID_EMAIL");
  }
  const note = (input.note ?? "").trim().slice(0, 300);
  const now = input.now ?? new Date();
  const mailer = input.mailer ?? sendEnterpriseAccessEmail;
  const records = await listEnterpriseAccessRecords();
  const existing = records.find(record => record.email === email);

  if (existing && isActive(existing, now)) {
    throw new EnterpriseAccessError("Доступ для этой почты уже активирован.", 409, "ALREADY_ACTIVE");
  }

  const token = newToken();
  const tokenHash = hashEnterpriseAccessToken(token);
  const expiresAt = inviteExpiresAt(now);
  let record: EnterpriseAccessRecord;
  let resent = false;

  if (existing && existing.status === "pending") {
    const updated = await updateEnterpriseAccessRecord(existing.id, {
      tokenHash,
      expiresAt,
      note: note || existing.note,
      createdBy: input.actor.id,
      createdByEmail: input.actor.email,
    });
    if (!updated) throw new EnterpriseAccessError("Не удалось сохранить доступ. Попробуйте ещё раз.", 500, "SAVE_FAILED");
    record = updated;
    resent = true;
  } else {
    record = await createEnterpriseAccessRecord({
      id: `ent_${randomUUID()}`,
      email,
      status: "pending",
      note,
      tokenHash,
      createdAt: now.toISOString(),
      createdBy: input.actor.id,
      createdByEmail: input.actor.email,
      sentAt: null,
      expiresAt,
      acceptedAt: null,
      acceptedBy: "",
      accessUntil: null,
      revokedAt: null,
      revokedBy: "",
    });
  }

  const link = enterpriseAccessLink(input.baseUrl, token);
  let sentAt: string;
  try {
    await mailer({ to: email, link, note: note || record.note });
    sentAt = now.toISOString();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new EnterpriseAccessError(`Письмо не отправлено: ${reason}`, 502, "MAIL_FAILED");
  }
  const saved = (await updateEnterpriseAccessRecord(record.id, { sentAt })) ?? record;

  await recordAudit({
    action: resent ? "enterprise.access.resent" : "enterprise.access.invited",
    actorType: input.actor.actorType ?? "user",
    actorId: input.actor.id,
    actorLabel: input.actor.email,
    target: saved.id,
    ip: input.actor.ip,
    details: { email, note: saved.note, expiresAt: saved.expiresAt, source: "owner_console" },
  });

  const items = await listEnterpriseAccess(now);
  return { ok: true, item: toEnterpriseAccessView(saved, now), link, emailSent: true, items };
}

export async function resendEnterpriseAccessInvite(input: {
  id: string;
  baseUrl: string;
  actor: EnterpriseAccessActor;
  now?: Date;
  mailer?: EnterpriseAccessMailer;
}): Promise<EnterpriseAccessInviteResult> {
  const existing = await getEnterpriseAccessRecord(input.id);
  if (!existing) throw new EnterpriseAccessError("Доступ не найден.", 404, "NOT_FOUND");
  if (existing.status === "revoked") throw new EnterpriseAccessError("Доступ отозван — выдайте новый.", 409, "REVOKED");
  if (existing.status === "accepted") throw new EnterpriseAccessError("Доступ уже активирован.", 409, "ALREADY_ACTIVE");
  return sendEnterpriseAccessInvite({
    email: existing.email,
    note: existing.note,
    baseUrl: input.baseUrl,
    actor: input.actor,
    now: input.now,
    mailer: input.mailer,
  });
}

export async function revokeEnterpriseAccess(input: {
  id: string;
  actor: EnterpriseAccessActor;
  now?: Date;
}): Promise<{ ok: true; item: EnterpriseAccessView; items: EnterpriseAccessView[] }> {
  const existing = await getEnterpriseAccessRecord(input.id);
  if (!existing) throw new EnterpriseAccessError("Доступ не найден.", 404, "NOT_FOUND");
  const now = input.now ?? new Date();
  let saved = existing;
  if (existing.status !== "revoked") {
    const updated = await updateEnterpriseAccessRecord(existing.id, {
      status: "revoked",
      tokenHash: "",
      revokedAt: now.toISOString(),
      revokedBy: input.actor.email || input.actor.id,
    });
    if (!updated) throw new EnterpriseAccessError("Не удалось отозвать доступ. Попробуйте ещё раз.", 500, "SAVE_FAILED");
    saved = updated;
    await recordAudit({
      action: "enterprise.access.revoked",
      actorType: input.actor.actorType ?? "user",
      actorId: input.actor.id,
      actorLabel: input.actor.email,
      target: saved.id,
      ip: input.actor.ip,
      details: { email: saved.email, source: "owner_console" },
    });
  }
  const items = await listEnterpriseAccess(now);
  return { ok: true, item: toEnterpriseAccessView(saved, now), items };
}

export type AcceptEnterpriseAccessInput = {
  token: string;
  user: { id: string; email: string };
  ip?: string;
  now?: Date;
};

export type AcceptEnterpriseAccessResult = {
  ok: true;
  already: boolean;
  item: EnterpriseAccessView;
};

/**
 * Активация доступа по ссылке из письма. Ссылка одноразовая и привязана к почте:
 * войти по ней может только аккаунт с той же почтой. Тариф не меняется.
 */
export async function acceptEnterpriseAccess(input: AcceptEnterpriseAccessInput): Promise<AcceptEnterpriseAccessResult> {
  const token = input.token.trim();
  const now = input.now ?? new Date();
  if (!token) throw new EnterpriseAccessError("Вставьте ссылку или код из письма.", 400, "TOKEN_REQUIRED");
  const record = await findEnterpriseAccessByTokenHash(hashEnterpriseAccessToken(token));
  if (!record) {
    throw new EnterpriseAccessError("Ссылка недействительна или уже использована. Попросите отправить доступ заново.", 404, "INVALID_TOKEN");
  }
  if (record.status === "revoked") {
    throw new EnterpriseAccessError("Доступ отозван. Обратитесь к менеджеру NestDev.", 410, "REVOKED");
  }
  if (record.status === "accepted") {
    if (record.acceptedBy === input.user.id || record.email === normalizeEnterpriseEmail(input.user.email)) {
      return { ok: true, already: true, item: toEnterpriseAccessView(record, now) };
    }
    throw new EnterpriseAccessError("Ссылка уже использована другим аккаунтом. Попросите отправить доступ заново.", 409, "USED");
  }
  if (Date.parse(record.expiresAt) <= now.getTime()) {
    throw new EnterpriseAccessError("Срок ссылки истёк. Попросите отправить доступ заново.", 410, "EXPIRED");
  }
  if (record.email !== normalizeEnterpriseEmail(input.user.email)) {
    throw new EnterpriseAccessError(
      `Доступ выдан на почту ${record.email}. Войдите в аккаунт с этой почтой.`,
      403,
      "EMAIL_MISMATCH",
    );
  }
  const updated = await updateEnterpriseAccessRecord(record.id, {
    status: "accepted",
    acceptedAt: now.toISOString(),
    acceptedBy: input.user.id,
    tokenHash: "",
    accessUntil: null,
    expiresAt: record.expiresAt,
  });
  if (!updated) throw new EnterpriseAccessError("Не удалось активировать доступ. Попробуйте ещё раз.", 500, "SAVE_FAILED");

  const message = "Доступ к «Интерпрайзу» открыт. Откройте «Компании и отделы», создайте компанию, выберите тариф «Интерпрайз» и выставьте счёт на оплату.";
  try {
    await createNotification({ userId: input.user.id, kind: "plan", message, now });
  } catch (error) {
    console.error("[enterprise-access] не удалось создать уведомление для " + input.user.id, error);
  }

  await recordAudit({
    action: "enterprise.access.accepted",
    actorType: "user",
    actorId: input.user.id,
    actorLabel: input.user.email,
    target: updated.id,
    ip: input.ip,
    details: { email: updated.email, note: "Доступ к «Интерпрайзу» без привязки тарифа" },
  });

  return { ok: true, already: false, item: toEnterpriseAccessView(updated, now) };
}
