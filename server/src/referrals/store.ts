import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { discardTempFile } from "../storage/temp-file.js";
import { getTable, isPostgresEnabled, ydbQuery } from "../storage/ydb.js";
import { newReferralCode, normalizeReferralCode } from "./codes.js";

/**
 * Реферальные приглашения.
 *
 * Связь «кто пригласил» пишется один раз — при регистрации приглашённого. Второе приглашение
 * тому же аккаунту не создаёт новую строку: иначе награду можно было бы переиграть после оплаты
 * и получить её дважды.
 *
 * `referrals.invited_user_id` — первичный ключ, поэтому повторная регистрация с тем же адресом
 * (или повторная доставка запроса) не меняет пригласившего.
 *
 * Награда начисляется после первой оплаты подписки, а не после регистрации: пустые аккаунты
 * ничего не стоят. Само начисление делает `reward.ts`, здесь только состояние приглашения.
 */

export type ReferralStatus = "pending" | "rewarded";

export type Referral = {
  invitedUserId: string;
  inviterUserId: string;
  code: string;
  status: ReferralStatus;
  /** Счёт подписки, после которого начислена награда. */
  invId: number | null;
  /** Сколько кредитов начислено за это приглашение (обе стороны вместе). */
  credits: number;
  createdAt: string;
  rewardedAt: string | null;
};

export type ReferralSummary = {
  code: string;
  /** Сколько аккаунтов зарегистрировались по ссылке. */
  invited: number;
  /** Из них оплатили: за них награда уже начислена. */
  paid: number;
  /** Сколько кредитов человек получил за приглашения. */
  creditsEarned: number;
};

type CodeRecord = { userId: string; code: string; createdAt: string };

type CodeRow = { user_id: string; code: string; created_at: string };
type InviteRow = {
  invited_user_id: string;
  inviter_user_id: string;
  code: string;
  status: string;
  inv_id: number | string | bigint | null;
  credits: number | string | bigint;
  created_at: string;
  rewarded_at: string | null;
};

const locks = new Map<string, Promise<unknown>>();

async function withLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const current = previous.then(() => gate);
  locks.set(key, current);
  await previous;
  try { return await action(); }
  finally { release(); if (locks.get(key) === current) locks.delete(key); }
}

function referralsDir() {
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), "referrals");
}
const codesFile = () => path.join(referralsDir(), "codes.json");
const invitesFile = () => path.join(referralsDir(), "invites.json");

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(file, "utf8")) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

async function writeJsonAtomic(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try { await writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 }); await rename(temp, file); }
  catch (error) { await discardTempFile(temp); throw error; }
}

function referralFromRow(row: InviteRow): Referral {
  return {
    invitedUserId: row.invited_user_id,
    inviterUserId: row.inviter_user_id,
    code: row.code,
    status: row.status === "rewarded" ? "rewarded" : "pending",
    invId: row.inv_id === null ? null : Number(row.inv_id),
    credits: Number(row.credits ?? 0),
    createdAt: row.created_at,
    rewardedAt: row.rewarded_at,
  };
}

/**
 * Личный код аккаунта. Выдаётся при первом обращении и не меняется: старые ссылки должны
 * продолжать работать, даже если человек давно не заходил.
 */
export async function referralCodeFor(userId: string, now = new Date()): Promise<string> {
  if (isPostgresEnabled()) {
    const [existing] = await ydbQuery()<CodeRow[]>`
      SELECT user_id, code, created_at FROM ${ydbQuery().identifier(getTable("referral_codes"))}
      WHERE user_id = ${userId}
      LIMIT 1
    `;
    if (existing[0]) return existing[0].code;
    const createdAt = now.toISOString();
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newReferralCode();
      const [inserted] = await ydbQuery()<CodeRow[]>`
        INSERT INTO ${ydbQuery().identifier(getTable("referral_codes"))} (user_id, code, created_at)
        VALUES (${userId}, ${code}, ${createdAt})
        ON CONFLICT DO NOTHING
        RETURNING user_id, code, created_at
      `;
      if (inserted[0]) return inserted[0].code;
      // Код занят другим аккаунтом или строку успел создать параллельный запрос: читаем ещё раз.
      const [again] = await ydbQuery()<CodeRow[]>`
        SELECT user_id, code, created_at FROM ${ydbQuery().identifier(getTable("referral_codes"))}
        WHERE user_id = ${userId}
        LIMIT 1
      `;
      if (again[0]) return again[0].code;
    }
    throw new Error("Не удалось выдать реферальный код");
  }
  return withLock("referral-codes", async () => {
    const codes = await readJson<CodeRecord[]>(codesFile(), []);
    const existing = codes.find(item => item.userId === userId);
    if (existing) return existing.code;
    let code = newReferralCode();
    while (codes.some(item => item.code === code)) code = newReferralCode();
    codes.push({ userId, code, createdAt: now.toISOString() });
    await writeJsonAtomic(codesFile(), codes);
    return code;
  });
}

/**
 * Записывает пригласившего за новым аккаунтом. Возвращает `null`, если код неизвестен, это код
 * самого человека или аккаунт уже был привязан к кому-то другому.
 */
export async function attributeReferral(input: {
  invitedUserId: string;
  code?: string | null;
  now?: Date;
}): Promise<Referral | null> {
  const code = normalizeReferralCode(input.code);
  if (!code) return null;
  const now = input.now ?? new Date();
  if (isPostgresEnabled()) {
    const [owners] = await ydbQuery()<CodeRow[]>`
      SELECT user_id, code, created_at FROM ${ydbQuery().identifier(getTable("referral_codes"))}
      WHERE code = ${code}
      LIMIT 1
    `;
    const inviterUserId = owners[0]?.user_id;
    if (!inviterUserId || inviterUserId === input.invitedUserId) return null;
    const [inserted] = await ydbQuery()<InviteRow[]>`
      INSERT INTO ${ydbQuery().identifier(getTable("referrals"))}
        (invited_user_id, inviter_user_id, code, status, inv_id, credits, created_at, rewarded_at)
      VALUES (${input.invitedUserId}, ${inviterUserId}, ${code}, ${"pending"}, ${null}, ${0}, ${now.toISOString()}, ${null})
      ON CONFLICT (invited_user_id) DO NOTHING
      RETURNING invited_user_id, inviter_user_id, code, status, inv_id, credits, created_at, rewarded_at
    `;
    return inserted[0] ? referralFromRow(inserted[0]) : null;
  }
  return withLock("referrals", async () => {
    const codes = await readJson<CodeRecord[]>(codesFile(), []);
    const inviterUserId = codes.find(item => item.code === code)?.userId;
    if (!inviterUserId || inviterUserId === input.invitedUserId) return null;
    const invites = await readJson<Referral[]>(invitesFile(), []);
    if (invites.some(item => item.invitedUserId === input.invitedUserId)) return null;
    const referral: Referral = {
      invitedUserId: input.invitedUserId,
      inviterUserId,
      code,
      status: "pending",
      invId: null,
      credits: 0,
      createdAt: now.toISOString(),
      rewardedAt: null,
    };
    invites.push(referral);
    await writeJsonAtomic(invitesFile(), invites);
    return referral;
  });
}

/** Неоплаченное приглашение приглашённого: из него считается награда после оплаты. */
export async function pendingReferral(invitedUserId: string): Promise<Referral | null> {
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<InviteRow[]>`
      SELECT invited_user_id, inviter_user_id, code, status, inv_id, credits, created_at, rewarded_at
      FROM ${ydbQuery().identifier(getTable("referrals"))}
      WHERE invited_user_id = ${invitedUserId} AND status <> ${"rewarded"}
      LIMIT 1
    `;
    return rows[0] ? referralFromRow(rows[0]) : null;
  }
  const invites = await readJson<Referral[]>(invitesFile(), []);
  return invites.find(item => item.invitedUserId === invitedUserId && item.status !== "rewarded") ?? null;
}

/**
 * Закрывает приглашение после оплаты. `status <> 'rewarded'` в условии делает вызов
 * идемпотентным: повторное уведомление Робокассы не меняет ни счёт, ни сумму.
 */
export async function markReferralRewarded(
  invitedUserId: string,
  input: { invId: number; credits: number; now?: Date },
): Promise<boolean> {
  const now = input.now ?? new Date();
  const rewardedAt = now.toISOString();
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<Array<{ invited_user_id: string }>>`
      UPDATE ${ydbQuery().identifier(getTable("referrals"))}
      SET status = ${"rewarded"}, inv_id = ${input.invId}, credits = ${Math.max(0, Math.round(input.credits))}, rewarded_at = ${rewardedAt}
      WHERE invited_user_id = ${invitedUserId} AND status <> ${"rewarded"}
      RETURNING invited_user_id
    `;
    return rows.length > 0;
  }
  return withLock("referrals", async () => {
    const invites = await readJson<Referral[]>(invitesFile(), []);
    const stored = invites.find(item => item.invitedUserId === invitedUserId);
    if (!stored || stored.status === "rewarded") return false;
    stored.status = "rewarded";
    stored.invId = input.invId;
    stored.credits = Math.max(0, Math.round(input.credits));
    stored.rewardedAt = rewardedAt;
    await writeJsonAtomic(invitesFile(), invites);
    return true;
  });
}

/** Что показывает личный кабинет: код, число приглашённых, число оплативших и заработок. */
export async function referralSummary(userId: string): Promise<ReferralSummary> {
  const code = await referralCodeFor(userId);
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<Array<{ status: string; credits: number | string | bigint }>>`
      SELECT status, credits FROM ${ydbQuery().identifier(getTable("referrals"))}
      WHERE inviter_user_id = ${userId}
    `;
    let invited = 0;
    let paid = 0;
    let creditsEarned = 0;
    for (const row of rows) {
      invited += 1;
      if (row.status !== "rewarded") continue;
      paid += 1;
      creditsEarned += Number(row.credits ?? 0);
    }
    return { code, invited, paid, creditsEarned };
  }
  const invites = await readJson<Referral[]>(invitesFile(), []);
  const own = invites.filter(item => item.inviterUserId === userId);
  const rewarded = own.filter(item => item.status === "rewarded");
  return {
    code,
    invited: own.length,
    paid: rewarded.length,
    creditsEarned: rewarded.reduce((sum, item) => sum + item.credits, 0),
  };
}
