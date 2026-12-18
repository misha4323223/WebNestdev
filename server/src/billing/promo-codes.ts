import { createHmac, randomInt, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { getPlatformEnv } from "../platform/platform-env.js";
import { getTable, isPostgresEnabled, ydbQuery } from "../storage/ydb.js";
import { getPayment } from "./store.js";
import {
  normalizePromoCode,
  promoCodeHint,
  promoPlansFromStorage,
  promoPlansToStorage,
  PROMO_RESERVATION_TTL_MS,
  promoRefusal,
  PromoRefusal,
  type PromoCodeRecord,
  type PromoPlanId,
  type PromoRedemption,
  type PromoRedemptionStatus,
  type PromoRefusalReason,
  type PromoUsageCounts,
} from "./promo-rules.js";

/**
 * Хранилище промокодов: PostgreSQL в бою, JSON-файлы локально.
 *
 * Код никогда не лежит в базе открытым: пишется HMAC-SHA256 от нормализованного значения.
 * Секрет берётся из `PROMO_CODE_SECRET`, а если он не задан — из пароля №2 Робокассы: без
 * стабильного секрета хеши перестали бы совпадать после перезапуска, а отдельный ключ
 * добавлять к уже настроенному магазину необязательно.
 *
 * Резерв применения создаётся в той же транзакции, что и проверка лимитов, с блокировкой
 * строки кода: два одновременных счёта по коду «на один раз» не могут оба увидеть «ещё можно».
 * В JSON-режиме ту же роль играет один последовательный замок.
 */

export class PromoCodeTakenError extends Error {
  constructor() {
    super("Промокод с таким кодом уже существует");
    this.name = "PromoCodeTakenError";
  }
}

export function promoSecret(): string {
  const own = (getPlatformEnv("PROMO_CODE_SECRET") ?? "").trim();
  if (own) return own;
  return (getPlatformEnv("ROBOKASSA_PASSWORD_2") ?? "").trim();
}

export function promoReady(): boolean {
  return Boolean(promoSecret());
}

export function promoCodeHash(normalizedCode: string): string {
  const secret = promoSecret();
  if (!secret) throw new Error("PROMO_CODE_SECRET не задан: промокоды недоступны");
  return createHmac("sha256", secret).update(normalizedCode, "utf8").digest("hex");
}

/** Алфавит без похожих символов: 0/O и 1/I не должны превращать код в ребус. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomGroup(length: number) {
  let out = "";
  for (let index = 0; index < length; index += 1) out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return out;
}

/** Читаемый код для админки; хранится и проверяется он без дефисов. */
export function generatePromoCode() {
  return "NEST-" + randomGroup(4) + "-" + randomGroup(4);
}

const root = process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev");
const codesFile = () => path.join(root, "billing", "promo-codes.json");
const redemptionsFile = () => path.join(root, "billing", "promo-redemptions.json");

let gate: Promise<unknown> = Promise.resolve();

/** Один замок на все изменения промокодов: файловых операций немного, а порядок важен. */
function withLock<T>(action: () => Promise<T>): Promise<T> {
  const run = gate.then(action, action);
  gate = run.catch(() => undefined);
  return run;
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

async function writeJsonAtomic(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

type PromoCodeRow = {
  id: string;
  code_hash: string;
  code_hint: string;
  label: string;
  discount_percent: number | string;
  plans: string;
  starts_at: string | null;
  ends_at: string | null;
  max_redemptions: number | string | null;
  max_per_user: number | string | null;
  enabled: boolean | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
};

function codeFromRow(row: PromoCodeRow): PromoCodeRecord {
  return {
    id: row.id,
    codeHash: row.code_hash,
    codeHint: row.code_hint,
    label: row.label,
    discountPercent: Number(row.discount_percent),
    plans: promoPlansFromStorage(row.plans),
    startsAt: row.starts_at || null,
    endsAt: row.ends_at || null,
    maxRedemptions: Number(row.max_redemptions ?? 0),
    maxPerUser: Number(row.max_per_user ?? 1),
    enabled: Boolean(row.enabled),
    deletedAt: row.deleted_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

type RedemptionRow = {
  id: string;
  code_id: string;
  user_id: string;
  inv_id: number | string | bigint;
  status: string;
  discount_percent: number | string;
  base_amount: number | string | bigint;
  amount: number | string | bigint;
  created_at: string;
  expires_at: string;
  applied_at: string | null;
};

function redemptionFromRow(row: RedemptionRow): PromoRedemption {
  return {
    id: row.id,
    codeId: row.code_id,
    userId: row.user_id,
    invId: Number(row.inv_id),
    status: row.status as PromoRedemptionStatus,
    discountPercent: Number(row.discount_percent),
    baseAmount: Number(row.base_amount),
    amount: Number(row.amount),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    appliedAt: row.applied_at || null,
  };
}

export async function getPromoCode(id: string): Promise<PromoCodeRecord | null> {
  if (isPostgresEnabled()) {
    const [found] = await ydbQuery()<PromoCodeRow[]>`
      SELECT id, code_hash, code_hint, label, discount_percent, plans, starts_at, ends_at, max_redemptions, max_per_user, enabled, deleted_at, created_at, updated_at
      FROM ${ydbQuery().identifier(getTable("promo_codes"))}
      WHERE id = ${id} LIMIT 1
    `;
    return found[0] ? codeFromRow(found[0]) : null;
  }
  const codes = await readJson<PromoCodeRecord[]>(codesFile(), []);
  return codes.find(code => code.id === id) ?? null;
}

/** Поиск по введённому коду. Удалённые коды не находятся: они больше не принимаются. */
export async function promoByCode(raw: string): Promise<PromoCodeRecord | null> {
  const normalized = normalizePromoCode(raw);
  if (!normalized) return null;
  const hash = promoCodeHash(normalized);
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<PromoCodeRow[]>`
      SELECT id, code_hash, code_hint, label, discount_percent, plans, starts_at, ends_at, max_redemptions, max_per_user, enabled, deleted_at, created_at, updated_at
      FROM ${ydbQuery().identifier(getTable("promo_codes"))}
      WHERE code_hash = ${hash} AND deleted_at IS NULL
      LIMIT 1
    `;
    return rows[0] ? codeFromRow(rows[0]) : null;
  }
  const codes = await readJson<PromoCodeRecord[]>(codesFile(), []);
  return codes.find(code => code.codeHash === hash && !code.deletedAt) ?? null;
}

export async function listPromoCodes(options: { includeDeleted?: boolean; limit?: number } = {}) {
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 200)));
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<PromoCodeRow[]>`
      SELECT id, code_hash, code_hint, label, discount_percent, plans, starts_at, ends_at, max_redemptions, max_per_user, enabled, deleted_at, created_at, updated_at
      FROM ${ydbQuery().identifier(getTable("promo_codes"))}
      ORDER BY created_at DESC
      LIMIT ${limit}
    `;
    const codes = rows.map(codeFromRow);
    return options.includeDeleted ? codes : codes.filter(code => !code.deletedAt);
  }
  const codes = (await readJson<PromoCodeRecord[]>(codesFile(), []))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, limit);
  return options.includeDeleted ? codes : codes.filter(code => !code.deletedAt);
}

export type CreatePromoCodeInput = {
  code: string;
  label?: string;
  discountPercent: number;
  plans?: PromoPlanId[];
  startsAt?: string | null;
  endsAt?: string | null;
  maxRedemptions?: number;
  maxPerUser?: number;
  enabled?: boolean;
  now?: Date;
};

export async function createPromoCode(input: CreatePromoCodeInput): Promise<PromoCodeRecord> {
  const normalized = normalizePromoCode(input.code);
  const hash = promoCodeHash(normalized);
  const now = input.now ?? new Date();
  const record: PromoCodeRecord = {
    id: randomUUID(),
    codeHash: hash,
    codeHint: promoCodeHint(normalized),
    label: (input.label ?? "").trim(),
    discountPercent: input.discountPercent,
    plans: input.plans ?? [],
    startsAt: input.startsAt ?? null,
    endsAt: input.endsAt ?? null,
    maxRedemptions: Math.max(0, Math.trunc(input.maxRedemptions ?? 0)),
    maxPerUser: Math.max(1, Math.trunc(input.maxPerUser ?? 1)),
    enabled: input.enabled !== false,
    deletedAt: null,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  if (isPostgresEnabled()) {
    try {
      await ydbQuery()`
        INSERT INTO ${ydbQuery().identifier(getTable("promo_codes"))}
          (id, code_hash, code_hint, label, discount_percent, plans, starts_at, ends_at, max_redemptions, max_per_user, enabled, deleted_at, created_at, updated_at)
        VALUES (${record.id}, ${record.codeHash}, ${record.codeHint}, ${record.label}, ${record.discountPercent},
                ${promoPlansToStorage(record.plans)}, ${record.startsAt}, ${record.endsAt}, ${record.maxRedemptions},
                ${record.maxPerUser}, ${record.enabled}, ${record.deletedAt}, ${record.createdAt}, ${record.updatedAt})
      `;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new PromoCodeTakenError();
      throw error;
    }
    return record;
  }
  return withLock(async () => {
    const codes = await readJson<PromoCodeRecord[]>(codesFile(), []);
    if (codes.some(code => code.codeHash === hash && !code.deletedAt)) throw new PromoCodeTakenError();
    codes.push(record);
    await writeJsonAtomic(codesFile(), codes);
    return record;
  });
}

export type PromoCodePatch = {
  label?: string;
  discountPercent?: number;
  plans?: PromoPlanId[];
  startsAt?: string | null;
  endsAt?: string | null;
  maxRedemptions?: number;
  maxPerUser?: number;
  enabled?: boolean;
};

function applyPatch(code: PromoCodeRecord, patch: PromoCodePatch, now: Date): PromoCodeRecord {
  return {
    ...code,
    label: patch.label !== undefined ? patch.label.trim() : code.label,
    discountPercent: patch.discountPercent !== undefined ? patch.discountPercent : code.discountPercent,
    plans: patch.plans !== undefined ? patch.plans : code.plans,
    startsAt: patch.startsAt !== undefined ? patch.startsAt : code.startsAt,
    endsAt: patch.endsAt !== undefined ? patch.endsAt : code.endsAt,
    maxRedemptions: patch.maxRedemptions !== undefined ? Math.max(0, Math.trunc(patch.maxRedemptions)) : code.maxRedemptions,
    maxPerUser: patch.maxPerUser !== undefined ? Math.max(1, Math.trunc(patch.maxPerUser)) : code.maxPerUser,
    enabled: patch.enabled !== undefined ? patch.enabled : code.enabled,
    updatedAt: now.toISOString(),
  };
}

export async function updatePromoCode(id: string, patch: PromoCodePatch, now = new Date()): Promise<PromoCodeRecord | null> {
  const current = await getPromoCode(id);
  if (!current || current.deletedAt) return null;
  const next = applyPatch(current, patch, now);
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<Array<{ id: string }>>`
      UPDATE ${ydbQuery().identifier(getTable("promo_codes"))}
      SET label = ${next.label}, discount_percent = ${next.discountPercent}, plans = ${promoPlansToStorage(next.plans)},
          starts_at = ${next.startsAt}, ends_at = ${next.endsAt}, max_redemptions = ${next.maxRedemptions},
          max_per_user = ${next.maxPerUser}, enabled = ${next.enabled}, updated_at = ${next.updatedAt}
      WHERE id = ${id} AND deleted_at IS NULL
      RETURNING id
    `;
    return rows[0] ? next : null;
  }
  return withLock(async () => {
    const codes = await readJson<PromoCodeRecord[]>(codesFile(), []);
    const index = codes.findIndex(code => code.id === id && !code.deletedAt);
    if (index === -1) return null;
    codes[index] = next;
    await writeJsonAtomic(codesFile(), codes);
    return next;
  });
}

/** Мягкое удаление: код исчезает из списка и перестаёт приниматься, история остаётся. */
export async function deletePromoCode(id: string, now = new Date()): Promise<boolean> {
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<Array<{ id: string }>>`
      UPDATE ${ydbQuery().identifier(getTable("promo_codes"))}
      SET deleted_at = ${now.toISOString()}, enabled = ${false}, updated_at = ${now.toISOString()}
      WHERE id = ${id} AND deleted_at IS NULL
      RETURNING id
    `;
    return rows.length > 0;
  }
  return withLock(async () => {
    const codes = await readJson<PromoCodeRecord[]>(codesFile(), []);
    const code = codes.find(item => item.id === id && !item.deletedAt);
    if (!code) return false;
    code.deletedAt = now.toISOString();
    code.enabled = false;
    code.updatedAt = now.toISOString();
    await writeJsonAtomic(codesFile(), codes);
    return true;
  });
}

function usageFromRows(rows: PromoRedemption[], codeId: string, userId: string, now: Date): PromoUsageCounts {
  let applied = 0;
  let reserved = 0;
  let usedByUser = 0;
  const moment = now.getTime();
  for (const row of rows) {
    if (row.codeId !== codeId) continue;
    const activeReservation = row.status === "reserved" && Date.parse(row.expiresAt) > moment;
    if (row.status === "applied") applied += 1;
    else if (activeReservation) reserved += 1;
    if (row.userId === userId && (row.status === "applied" || activeReservation)) usedByUser += 1;
  }
  return { applied, reserved, usedByUser };
}

export async function promoUsage(codeId: string, userId: string, now = new Date()): Promise<PromoUsageCounts> {
  if (isPostgresEnabled()) {
    const nowIso = now.toISOString();
    const [rows] = await ydbQuery()<Array<{ applied: number | string; reserved: number | string; used: number | string }>>`
      SELECT
        COUNT(*) FILTER (WHERE status = 'applied') AS applied,
        COUNT(*) FILTER (WHERE status = 'reserved' AND expires_at > ${nowIso}) AS reserved,
        COUNT(*) FILTER (WHERE user_id = ${userId} AND (status = 'applied' OR (status = 'reserved' AND expires_at > ${nowIso}))) AS used
      FROM ${ydbQuery().identifier(getTable("promo_redemptions"))}
      WHERE code_id = ${codeId}
    `;
    return {
      applied: Number(rows[0]?.applied ?? 0),
      reserved: Number(rows[0]?.reserved ?? 0),
      usedByUser: Number(rows[0]?.used ?? 0),
    };
  }
  const rows = await readJson<PromoRedemption[]>(redemptionsFile(), []);
  return usageFromRows(rows, codeId, userId, now);
}

/** Счётчики для списка админки одним запросом: иначе каждый код давал бы отдельный COUNT. */
export async function promoCodesUsage(codeIds: string[], now = new Date()): Promise<Map<string, PromoUsageCounts>> {
  const result = new Map<string, PromoUsageCounts>();
  for (const id of codeIds) result.set(id, { applied: 0, reserved: 0, usedByUser: 0 });
  if (!codeIds.length) return result;
  if (isPostgresEnabled()) {
    const nowIso = now.toISOString();
    const [rows] = await ydbQuery()<Array<{ code_id: string; applied: number | string; reserved: number | string }>>`
      SELECT code_id,
        COUNT(*) FILTER (WHERE status = 'applied') AS applied,
        COUNT(*) FILTER (WHERE status = 'reserved' AND expires_at > ${nowIso}) AS reserved
      FROM ${ydbQuery().identifier(getTable("promo_redemptions"))}
      WHERE code_id = ANY(${codeIds})
      GROUP BY code_id
    `;
    for (const row of rows) {
      result.set(row.code_id, {
        applied: Number(row.applied ?? 0),
        reserved: Number(row.reserved ?? 0),
        usedByUser: 0,
      });
    }
    return result;
  }
  const redemptions = await readJson<PromoRedemption[]>(redemptionsFile(), []);
  const moment = now.getTime();
  for (const row of redemptions) {
    if (!result.has(row.codeId)) continue;
    const entry = result.get(row.codeId)!;
    if (row.status === "applied") entry.applied += 1;
    else if (row.status === "reserved" && Date.parse(row.expiresAt) > moment) entry.reserved += 1;
  }
  return result;
}

export type ReservePromoInput = {
  codeId: string;
  userId: string;
  invId: number;
  plan: PromoPlanId;
  discountPercent: number;
  baseAmount: number;
  amount: number;
  now?: Date;
};

/**
 * Резерв применения под выставленный счёт. Бросает `PromoRefusal`, если код уже не подходит.
 * Вызывается только после создания платежа: резерву нужен InvId, по которому ResultURL
 * подтвердит оплату.
 */
export async function reservePromoRedemption(input: ReservePromoInput): Promise<PromoRedemption> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const redemption: PromoRedemption = {
    id: randomUUID(),
    codeId: input.codeId,
    userId: input.userId,
    invId: input.invId,
    status: "reserved",
    discountPercent: input.discountPercent,
    baseAmount: input.baseAmount,
    amount: input.amount,
    createdAt: nowIso,
    expiresAt: new Date(now.getTime() + PROMO_RESERVATION_TTL_MS).toISOString(),
    appliedAt: null,
  };

  if (isPostgresEnabled()) {
    const outcome: { reason?: PromoRefusalReason; saved?: PromoRedemption } = {};
    await ydbQuery().transaction({}, async tx => {
      const [codeRows] = await tx<PromoCodeRow[]>`
        SELECT id, code_hash, code_hint, label, discount_percent, plans, starts_at, ends_at, max_redemptions, max_per_user, enabled, deleted_at, created_at, updated_at
        FROM ${tx.identifier(getTable("promo_codes"))}
        WHERE id = ${input.codeId}
        LIMIT 1
        FOR UPDATE
      `;
      const code = codeRows[0] ? codeFromRow(codeRows[0]) : null;
      if (!code) {
        outcome.reason = "not_found";
        return;
      }
      const [counts] = await tx<Array<{ applied: number | string; reserved: number | string; used: number | string }>>`
        SELECT
          COUNT(*) FILTER (WHERE status = 'applied') AS applied,
          COUNT(*) FILTER (WHERE status = 'reserved' AND expires_at > ${nowIso}) AS reserved,
          COUNT(*) FILTER (WHERE user_id = ${input.userId} AND (status = 'applied' OR (status = 'reserved' AND expires_at > ${nowIso}))) AS used
        FROM ${tx.identifier(getTable("promo_redemptions"))}
        WHERE code_id = ${input.codeId}
      `;
      const usage: PromoUsageCounts = {
        applied: Number(counts[0]?.applied ?? 0),
        reserved: Number(counts[0]?.reserved ?? 0),
        usedByUser: Number(counts[0]?.used ?? 0),
      };
      const reason = promoRefusal(code, input.plan, usage, now);
      if (reason) {
        outcome.reason = reason;
        return;
      }
      await tx`
        INSERT INTO ${tx.identifier(getTable("promo_redemptions"))}
          (id, code_id, user_id, inv_id, status, discount_percent, base_amount, amount, created_at, expires_at, applied_at)
        VALUES (${redemption.id}, ${redemption.codeId}, ${redemption.userId}, ${redemption.invId},
                ${redemption.status}, ${redemption.discountPercent}, ${redemption.baseAmount}, ${redemption.amount},
                ${redemption.createdAt}, ${redemption.expiresAt}, ${redemption.appliedAt})
      `;
      outcome.saved = redemption;
    });
    if (outcome.reason) throw new PromoRefusal(outcome.reason);
    if (!outcome.saved) throw new Error("промокод не зарезервирован");
    return outcome.saved;
  }

  return withLock(async () => {
    const codes = await readJson<PromoCodeRecord[]>(codesFile(), []);
    const code = codes.find(item => item.id === input.codeId);
    if (!code) throw new PromoRefusal("not_found");
    const redemptions = await readJson<PromoRedemption[]>(redemptionsFile(), []);
    const usage = usageFromRows(redemptions, input.codeId, input.userId, now);
    const reason = promoRefusal(code, input.plan, usage, now);
    if (reason) throw new PromoRefusal(reason);
    redemptions.push(redemption);
    await writeJsonAtomic(redemptionsFile(), redemptions);
    return redemption;
  });
}

/** Подтверждение оплаты: резерв становится применением. Повторный вызов ничего не меняет. */
export async function applyPromoRedemption(invId: number, now = new Date()): Promise<boolean> {
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<Array<{ id: string }>>`
      UPDATE ${ydbQuery().identifier(getTable("promo_redemptions"))}
      SET status = ${"applied"}, applied_at = ${now.toISOString()}
      WHERE inv_id = ${invId} AND status = ${"reserved"}
      RETURNING id
    `;
    return rows.length > 0;
  }
  return withLock(async () => {
    const redemptions = await readJson<PromoRedemption[]>(redemptionsFile(), []);
    const row = redemptions.find(item => item.invId === invId && item.status === "reserved");
    if (!row) return false;
    row.status = "applied";
    row.appliedAt = now.toISOString();
    await writeJsonAtomic(redemptionsFile(), redemptions);
    return true;
  });
}

export async function listPromoRedemptions(codeId: string, limit = 100): Promise<PromoRedemption[]> {
  const size = Math.max(1, Math.min(500, Math.trunc(limit)));
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<RedemptionRow[]>`
      SELECT id, code_id, user_id, inv_id, status, discount_percent, base_amount, amount, created_at, expires_at, applied_at
      FROM ${ydbQuery().identifier(getTable("promo_redemptions"))}
      WHERE code_id = ${codeId}
      ORDER BY created_at DESC
      LIMIT ${size}
    `;
    return rows.map(redemptionFromRow);
  }
  return (await readJson<PromoRedemption[]>(redemptionsFile(), []))
    .filter(row => row.codeId === codeId)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, size);
}

async function updateRedemptionStatus(id: string, status: PromoRedemptionStatus, appliedAt: string | null) {
  if (isPostgresEnabled()) {
    await ydbQuery()`
      UPDATE ${ydbQuery().identifier(getTable("promo_redemptions"))}
      SET status = ${status}, applied_at = ${appliedAt}
      WHERE id = ${id} AND status = ${"reserved"}
    `;
    return;
  }
  await withLock(async () => {
    const rows = await readJson<PromoRedemption[]>(redemptionsFile(), []);
    const row = rows.find(item => item.id === id && item.status === "reserved");
    if (!row) return;
    row.status = status;
    row.appliedAt = appliedAt;
    await writeJsonAtomic(redemptionsFile(), rows);
  });
}

/**
 * Сверка просроченных резервов. Если счёт успели оплатить, но уведомление пришло после срока,
 * резерв превращается в применение; неоплаченный — освобождает лимит. Запускается свипером
 * биллинга и не зависит от того, дошло ли до этого ResultURL-подтверждение.
 */
export async function reconcilePromoRedemptions(now = new Date(), limit = 500): Promise<{ applied: number; released: number }> {
  const nowIso = now.toISOString();
  let expired: PromoRedemption[];
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<RedemptionRow[]>`
      SELECT id, code_id, user_id, inv_id, status, discount_percent, base_amount, amount, created_at, expires_at, applied_at
      FROM ${ydbQuery().identifier(getTable("promo_redemptions"))}
      WHERE status = ${"reserved"} AND expires_at <= ${nowIso}
      ORDER BY expires_at
      LIMIT ${Math.max(1, Math.min(500, Math.trunc(limit)))}
    `;
    expired = rows.map(redemptionFromRow);
  } else {
    const moment = now.getTime();
    expired = (await readJson<PromoRedemption[]>(redemptionsFile(), []))
      .filter(row => row.status === "reserved" && Date.parse(row.expiresAt) <= moment)
      .sort((left, right) => left.expiresAt.localeCompare(right.expiresAt))
      .slice(0, Math.max(1, Math.min(500, Math.trunc(limit))));
  }
  let applied = 0;
  let released = 0;
  for (const row of expired) {
    const payment = await getPayment(row.invId);
    if (payment?.status === "paid") {
      await updateRedemptionStatus(row.id, "applied", nowIso);
      applied += 1;
    } else {
      await updateRedemptionStatus(row.id, "released", null);
      released += 1;
    }
  }
  return { applied, released };
}
