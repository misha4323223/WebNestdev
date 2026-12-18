import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { discardTempFile } from "../storage/temp-file.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { isPostgresEnabled, ydbQuery, getTable } from "../storage/ydb.js";

/**
 * Контактные данные аккаунта: имя, почта для связи и согласия на письма.
 *
 * Хранится отдельно от настроек интерфейса (user_settings): это не переключатель темы, а данные
 * профиля, которые заполняются один раз при первом входе. Наличие записи — единственный признак
 * того, что знакомство пройдено: так его увидят и аккаунты, созданные до появления знакомства,
 * у которых записи ещё нет.
 */
export type OnboardingInput = {
  name: string;
  /** Почта для связи; пустая строка — человек не захотел её оставлять. */
  email: string;
  /** Письма о работе сервиса: сбои, лимиты, важные изменения. */
  newsletter: boolean;
  /** Рекламные и информационные письма: без явного согласия рассылка не уходит. */
  productUpdates: boolean;
  /** Откуда человек узнал о NestDev — ответ из знакомства. */
  source?: string;
};

export type OnboardingProfile = {
  name: string;
  email: string;
  newsletter: boolean;
  productUpdates: boolean;
  source: string;
  completedAt: string;
  updatedAt: string;
};

const root = process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev");
const profilesFile = path.join(root, "account", "profiles.json");

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(file, "utf8")) as T; } catch (error) {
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

export async function getUserProfile(userId: string): Promise<OnboardingProfile | null> {
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<Array<{
      name: string; email: string; newsletter: boolean; product_updates: boolean;
      source: string; completed_at: string; updated_at: string;
    }>>`
      SELECT name,email,newsletter,product_updates,source,completed_at,updated_at
      FROM ${ydbQuery().identifier(getTable("user_profiles"))} WHERE user_id = ${userId} LIMIT 1
    `;
    const row = rows?.[0];
    return row ? {
      name: row.name,
      email: row.email,
      newsletter: Boolean(row.newsletter),
      productUpdates: Boolean(row.product_updates),
      source: row.source ?? "",
      completedAt: row.completed_at,
      updatedAt: row.updated_at,
    } : null;
  }
  const all = await readJson<Record<string, OnboardingProfile>>(profilesFile, {});
  const profile = all[userId];
  return profile ? { ...profile, source: profile.source ?? "" } : null;
}

/**
 * Повторное сохранение (например, если человек вернулся на первый экран) обновляет контакты,
 * но не сдвигает дату знакомства: она отвечает на вопрос «когда оставил данные», а не «когда
 * последний раз открывал форму».
 */
export async function saveUserProfile(userId: string, input: OnboardingInput): Promise<OnboardingProfile> {
  const now = new Date().toISOString();
  const existing = await getUserProfile(userId);
  const profile: OnboardingProfile = {
    name: input.name.trim(),
    email: input.email.trim().toLowerCase(),
    newsletter: input.newsletter,
    productUpdates: input.productUpdates,
    source: (input.source ?? existing?.source ?? "").trim().slice(0, 80),
    completedAt: existing?.completedAt ?? now,
    updatedAt: now,
  };
  if (isPostgresEnabled()) {
    await ydbQuery()`
      UPSERT INTO ${ydbQuery().identifier(getTable("user_profiles"))}
        (user_id,name,email,newsletter,product_updates,source,completed_at,updated_at)
      VALUES (${userId},${profile.name},${profile.email},${profile.newsletter},${profile.productUpdates},${profile.source},${profile.completedAt},${profile.updatedAt})
    `;
    return profile;
  }
  const all = await readJson<Record<string, OnboardingProfile>>(profilesFile, {});
  all[userId] = profile;
  await writeJsonAtomic(profilesFile, all);
  return profile;
}

/**
 * Удаление профиля вместе с аккаунтом: контакты и согласия — данные человека, а не проекта,
 * поэтому они уходят и в режиме `account`, когда проекты остаются платформе.
 */
export async function deleteUserProfile(userId: string): Promise<void> {
  if (isPostgresEnabled()) {
    await ydbQuery()`DELETE FROM ${ydbQuery().identifier(getTable("user_profiles"))} WHERE user_id = ${userId}`;
    return;
  }
  const all = await readJson<Record<string, OnboardingProfile>>(profilesFile, {});
  if (!(userId in all)) return;
  delete all[userId];
  await writeJsonAtomic(profilesFile, all);
}

/**
 * Правка уже сохранённого профиля: почта, имя и согласия меняются по одному полю, остальные
 * остаются как были. `null` — знакомство ещё не пройдено, менять нечего.
 */
export async function updateUserProfile(
  userId: string,
  patch: Partial<Omit<OnboardingInput, "source">> & { source?: string },
): Promise<OnboardingProfile | null> {
  const existing = await getUserProfile(userId);
  if (!existing) return null;
  return saveUserProfile(userId, {
    name: patch.name ?? existing.name,
    email: patch.email ?? existing.email,
    newsletter: patch.newsletter ?? existing.newsletter,
    productUpdates: patch.productUpdates ?? existing.productUpdates,
    source: patch.source ?? existing.source,
  });
}
