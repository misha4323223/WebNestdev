import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { discardTempFile } from "../storage/temp-file.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { isPostgresEnabled, ydbQuery, getTable } from "../storage/ydb.js";
import { getUserProfile } from "./profile-store.js";

/**
 * Ответы на вопросы знакомства: кто человек, какой у него опыт, что он строит и откуда узнал
 * о платформе.
 *
 * Отдельная таблица, а не колонки `user_profiles`: контакты нужны поддержке и рассылке, а эти
 * ответы — аналитике. Они сохраняются по одному, как только человек выбирает вариант, поэтому
 * воронка знакомания видна и у тех, кто закрыл форму на середине. Агент получает те же ответы
 * из запроса на создание проекта — таблица нужна для админки, а не для него.
 *
 * Поля — подписи вариантов как они есть в интерфейсе («Студент», «Первый проект»). Хранить коды
 * было бы компактнее, но подпись переживает переименование кода и читается в админке без словаря.
 */
export type OnboardingAnswersInput = {
  role?: string;
  level?: string;
  build?: string;
  goal?: string;
  /** Идея проекта своими словами — с последнего шага знакомства. */
  idea?: string;
  projectName?: string;
  source?: string;
};

export type OnboardingAnswers = {
  userId: string;
  role: string;
  level: string;
  build: string;
  goal: string;
  idea: string;
  projectName: string;
  source: string;
  /** Когда ответили на первый вопрос: дата знакомства не сдвигается правками. */
  createdAt: string;
  updatedAt: string;
};

/** Строка для админки: ответы вместе с контактами из профиля (если человек их оставил). */
export type OnboardingAnswerRow = OnboardingAnswers & { name: string; email: string };

export type OnboardingAnswerDimension = "role" | "level" | "build" | "goal" | "source";

export type OnboardingAnswerBreakdown = Record<OnboardingAnswerDimension, { label: string; count: number }[]>;

const root = process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev");
const answersFile = path.join(root, "account", "onboarding-answers.json");

/** Колонки таблицы: имя в SQL — по измерению, значения приходят только через параметры. */
const COLUMNS: Record<OnboardingAnswerDimension, string> = {
  role: "role",
  level: "level",
  build: "build",
  goal: "goal",
  source: "source",
};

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

/** Подпись варианта ограничена: в форме их конечное число, а в базе не должно быть простыни. */
function label(value: string | undefined, max = 80): string | undefined {
  return value === undefined ? undefined : value.trim().slice(0, max);
}

function normalize(row: {
  user_id: string; role: string; level: string; build: string; goal: string;
  idea: string; project_name: string; source: string; created_at: string; updated_at: string;
}): OnboardingAnswers {
  return {
    userId: String(row.user_id),
    role: row.role ?? "",
    level: row.level ?? "",
    build: row.build ?? "",
    goal: row.goal ?? "",
    idea: row.idea ?? "",
    projectName: row.project_name ?? "",
    source: row.source ?? "",
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export async function getOnboardingAnswers(userId: string): Promise<OnboardingAnswers | null> {
  if (isPostgresEnabled()) {
    const [rows] = await ydbQuery()<Array<{
      user_id: string; role: string; level: string; build: string; goal: string;
      idea: string; project_name: string; source: string; created_at: string; updated_at: string;
    }>>`
      SELECT user_id,role,level,build,goal,idea,project_name,source,created_at,updated_at
      FROM ${ydbQuery().identifier(getTable("onboarding_answers"))} WHERE user_id = ${userId} LIMIT 1
    `;
    return rows?.[0] ? normalize(rows[0]) : null;
  }
  const all = await readJson<Record<string, OnboardingAnswers>>(answersFile, {});
  return all[userId] ?? null;
}

/**
 * Сохранение по одному ответу: пустые поля не перезаписываются, поэтому выбор варианта на
 * втором вопросе не стирает ответ на первый. Дата знакомства ставится при первой записи.
 */
export async function saveOnboardingAnswers(userId: string, input: OnboardingAnswersInput): Promise<OnboardingAnswers> {
  const now = new Date().toISOString();
  const existing = await getOnboardingAnswers(userId);
  const answers: OnboardingAnswers = {
    userId,
    role: label(input.role) ?? existing?.role ?? "",
    level: label(input.level) ?? existing?.level ?? "",
    build: label(input.build) ?? existing?.build ?? "",
    goal: label(input.goal) ?? existing?.goal ?? "",
    idea: label(input.idea, 2000) ?? existing?.idea ?? "",
    projectName: label(input.projectName, 120) ?? existing?.projectName ?? "",
    source: label(input.source) ?? existing?.source ?? "",
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  if (isPostgresEnabled()) {
    await ydbQuery()`
      UPSERT INTO ${ydbQuery().identifier(getTable("onboarding_answers"))}
        (user_id,role,level,build,goal,idea,project_name,source,created_at,updated_at)
      VALUES (${userId},${answers.role},${answers.level},${answers.build},${answers.goal},${answers.idea},${answers.projectName},${answers.source},${answers.createdAt},${answers.updatedAt})
    `;
    return answers;
  }
  const all = await readJson<Record<string, OnboardingAnswers>>(answersFile, {});
  all[userId] = answers;
  await writeJsonAtomic(answersFile, all);
  return answers;
}

export type OnboardingAnswersQuery = {
  /** Начало окна в ISO-виде; строки старше не показываются. */
  since: string;
  /** Точное совпадение по источнику; пустая строка — без фильтра. */
  source?: string;
  limit: number;
  offset: number;
};

/**
 * Страница ответов для админки, свежие сверху. Имя и почта берутся из профиля: анкета их не
 * дублирует, иначе две копии контактов разошлись бы после правки в настройках.
 */
export async function listOnboardingAnswers(query: OnboardingAnswersQuery): Promise<{ total: number; rows: OnboardingAnswerRow[] }> {
  const source = (query.source ?? "").trim();
  if (isPostgresEnabled()) {
    const table = ydbQuery().identifier(getTable("onboarding_answers"));
    const profiles = ydbQuery().identifier(getTable("user_profiles"));
    const [rows] = await ydbQuery()<Array<{
      user_id: string; role: string; level: string; build: string; goal: string;
      idea: string; project_name: string; source: string; created_at: string; updated_at: string;
      name: string | null; email: string | null;
    }>>`
      SELECT a.user_id,a.role,a.level,a.build,a.goal,a.idea,a.project_name,a.source,
             a.created_at,a.updated_at,p.name,p.email
      FROM ${table} a
      LEFT JOIN ${profiles} p ON p.user_id = a.user_id
      WHERE a.updated_at >= ${query.since} AND (${source} = '' OR a.source = ${source})
      ORDER BY a.updated_at DESC
      LIMIT ${query.limit} OFFSET ${query.offset}
    `;
    const [countRows] = await ydbQuery()<Array<{ total: unknown }>>`
      SELECT COUNT(*) AS total FROM ${table} a
      WHERE a.updated_at >= ${query.since} AND (${source} = '' OR a.source = ${source})
    `;
    return {
      total: Number(countRows?.[0]?.total ?? 0),
      rows: (rows ?? []).map(row => ({
        ...normalize(row),
        name: row.name ?? "",
        email: row.email ?? "",
      })),
    };
  }

  const all = await readJson<Record<string, OnboardingAnswers>>(answersFile, {});
  const matching = Object.values(all)
    .filter(item => item.updatedAt >= query.since && (!source || item.source === source))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const page = matching.slice(query.offset, query.offset + query.limit);
  const rows: OnboardingAnswerRow[] = [];
  for (const item of page) {
    const profile = await getUserProfile(item.userId).catch(() => null);
    rows.push({ ...item, name: profile?.name ?? "", email: profile?.email ?? "" });
  }
  return { total: matching.length, rows };
}

/**
 * Распределение ответов по каждому вопросу за окно: админке нужна не только таблица, но и
 * «сколько студентов и откуда пришли».
 */
export async function onboardingAnswerBreakdown(since: string): Promise<OnboardingAnswerBreakdown> {
  const dimensions = Object.keys(COLUMNS) as OnboardingAnswerDimension[];
  const out = {} as OnboardingAnswerBreakdown;
  if (isPostgresEnabled()) {
    const table = ydbQuery().identifier(getTable("onboarding_answers"));
    for (const dimension of dimensions) {
      const column = ydbQuery().identifier(COLUMNS[dimension]);
      const [rows] = await ydbQuery()<Array<{ label: string | null; count: unknown }>>`
        SELECT ${column} AS label, COUNT(*) AS count
        FROM ${table}
        WHERE updated_at >= ${since}
        GROUP BY ${column}
        ORDER BY COUNT(*) DESC
      `;
      out[dimension] = (rows ?? [])
        .filter(row => (row.label ?? "") !== "")
        .map(row => ({ label: String(row.label), count: Number(row.count ?? 0) }));
    }
    return out;
  }
  const all = await readJson<Record<string, OnboardingAnswers>>(answersFile, {});
  const fresh = Object.values(all).filter(item => item.updatedAt >= since);
  for (const dimension of dimensions) {
    const counts = new Map<string, number>();
    for (const item of fresh) {
      const value = item[dimension];
      if (!value) continue;
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    out[dimension] = [...counts.entries()]
      .map(([value, count]) => ({ label: value, count }))
      .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));
  }
  return out;
}
