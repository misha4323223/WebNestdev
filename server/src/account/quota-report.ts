import { planDisplayName } from "../billing/plan-settings.js";
import { readFunctionManifest } from "../functions/manifest.js";
import { sandboxRootPath } from "../sandbox/config.js";
import { getTable, isPostgresEnabled, longQuery } from "../storage/ydb.js";
import { limitsForPlan, type PlanId } from "./plans.js";
import { platformDay } from "./usage-week.js";

/**
 * Квоты аккаунтов для внешней админки: сколько у человека лимит, сколько он занял и сколько
 * осталось.
 *
 * Источники те же, что у личного кабинета: `model_usage` — токены за месяц, `projects` и
 * `project_sizes` — проекты и место, `site_releases` — место сайтов, `token_bonuses` —
 * админская надбавка. Новых таблиц нет.
 *
 * Отчёт дорогой (сводные запросы по всем аккаунтам плюс чтение манифестов функций), поэтому
 * отдаётся только администратору и не кэшируется.
 *
 * В файловом режиме сводного запроса нет: отчёт честно отказывается, а не показывает нули.
 */

export type AccountQuota = {
  userId: string;
  email: string;
  plan: PlanId;
  planName: string;
  /** Пул токенов тарифа с админской надбавкой: это аналитический лимит, не кредиты. */
  tokenLimit: number;
  tokensUsed: number;
  tokensRemaining: number;
  projects: number;
  projectLimit: number;
  /** Опубликованные HTTP-функции во всех проектах аккаунта. */
  functions: number;
  /** Лимит функций на один сайт. */
  functionLimitPerSite: number;
  sites: number;
  /** Сколько сайтов можно держать в публикации; null — отдельного лимита нет. */
  siteLimit: number | null;
  storageBytes: number;
  storageLimitBytes: number;
};

export type QuotaReport = {
  generatedAt: string;
  month: string;
  accounts: AccountQuota[];
};

/** Лимиты тарифа без базы: одна функция для отчёта и для тестов. */
export function planQuota(plan: PlanId) {
  const limits = limitsForPlan(plan);
  return {
    projectLimit: limits.projects,
    functionLimitPerSite: limits.functionsPerSite,
    siteLimit: limits.hostingSites,
    storageLimitBytes: limits.storageBytes,
    tokenLimit: limits.agentTokensPerMonth,
  };
}

type QuotaRow = {
  user_id: string;
  email: string;
  plan: string;
  tokens_used: number | string | bigint | null;
  bonus_tokens: number | string | bigint | null;
  projects: number | string | bigint | null;
  sites: number | string | bigint | null;
  project_bytes: number | string | bigint | null;
  hosting_bytes: number | string | bigint | null;
};

const T = (name: string) => longQuery().identifier(getTable(name));

/**
 * Отчёт по всем аккаунтам. Один сводный запрос по каждому источнику вместо обхода аккаунтов:
 * иначе на сотне пользователей админка делала бы сотни запросов.
 */
export async function quotaReport(now = new Date()): Promise<QuotaReport> {
  if (!isPostgresEnabled()) {
    throw new Error("Отчёт по квотам доступен только при хранении в PostgreSQL");
  }
  const today = platformDay(now);
  const month = today.slice(0, 7);
  const first = month + "-01";
  const nowIso = now.toISOString();

  const [rows] = await longQuery()<QuotaRow[]>`
    SELECT u.id AS user_id,
           u.email,
           CASE
             WHEN s.user_id IS NOT NULL AND s.plan <> 'free' AND s.renews_at > ${nowIso}
               THEN s.plan
             ELSE 'free'
           END AS plan,
           COALESCE(m.tokens, 0) AS tokens_used,
           COALESCE(b.tokens, 0) AS bonus_tokens,
           COALESCE(p.count, 0) AS projects,
           COALESCE(site.count, 0) AS sites,
           COALESCE(ps.bytes, 0) AS project_bytes,
           COALESCE(sr.bytes, 0) AS hosting_bytes
    FROM ${T("users")} u
    LEFT JOIN ${T("billing_subscriptions")} s ON s.user_id = u.id
    LEFT JOIN (
      SELECT user_id, SUM(prompt_tokens + completion_tokens) AS tokens
      FROM ${T("model_usage")}
      WHERE usage_date >= ${first} AND usage_date <= ${today}
      GROUP BY user_id
    ) m ON m.user_id = u.id
    LEFT JOIN (
      SELECT user_id, SUM(tokens) AS tokens
      FROM ${T("token_bonuses")}
      WHERE month = ${month}
      GROUP BY user_id
    ) b ON b.user_id = u.id
    LEFT JOIN (
      SELECT user_id, COUNT(*) AS count FROM ${T("projects")} GROUP BY user_id
    ) p ON p.user_id = u.id
    LEFT JOIN (
      SELECT user_id, COUNT(*) AS count FROM ${T("sites")} GROUP BY user_id
    ) site ON site.user_id = u.id
    LEFT JOIN (
      SELECT user_id, SUM(size_bytes) AS bytes FROM ${T("project_sizes")} GROUP BY user_id
    ) ps ON ps.user_id = u.id
    LEFT JOIN (
      SELECT user_id, SUM(bytes) AS bytes FROM ${T("site_releases")}
      WHERE status = 'ready' GROUP BY user_id
    ) sr ON sr.user_id = u.id
    ORDER BY u.created_at
  `;

  const functions = await functionsByUser();
  const accounts = rows.map(row => {
    const plan: PlanId = row.plan === "pro" || row.plan === "team" || row.plan === "enterprise" ? row.plan : "free";
    const quota = planQuota(plan);
    const tokensUsed = Number(row.tokens_used ?? 0);
    const tokenLimit = quota.tokenLimit + Number(row.bonus_tokens ?? 0);
    return {
      userId: row.user_id,
      email: row.email,
      plan,
      planName: planDisplayName(plan),
      tokenLimit,
      tokensUsed,
      tokensRemaining: Math.max(0, tokenLimit - tokensUsed),
      projects: Number(row.projects ?? 0),
      projectLimit: quota.projectLimit,
      functions: functions.get(row.user_id) ?? 0,
      functionLimitPerSite: quota.functionLimitPerSite,
      sites: Number(row.sites ?? 0),
      siteLimit: quota.siteLimit,
      storageBytes: Number(row.project_bytes ?? 0) + Number(row.hosting_bytes ?? 0),
      storageLimitBytes: quota.storageLimitBytes,
    };
  });

  // Сверху — те, у кого расход ближе к пределу: ради этого вопрос и задаётся.
  accounts.sort((a, b) => relativeLoad(b) - relativeLoad(a) || b.tokensUsed - a.tokensUsed);
  return { generatedAt: nowIso, month, accounts };
}

function relativeLoad(account: AccountQuota): number {
  const shares = [
    account.tokenLimit > 0 ? account.tokensUsed / account.tokenLimit : 0,
    account.projectLimit > 0 ? account.projects / account.projectLimit : 0,
    account.storageLimitBytes > 0 ? account.storageBytes / account.storageLimitBytes : 0,
  ];
  return Math.max(...shares);
}

/**
 * Опубликованные функции по аккаунтам. Считается по манифестам проектов на диске: отдельного
 * счётчика в базе нет, а таблица релизов хранит общее число файлов.
 *
 * Каждый проект читается с потолком и без падения: испорченный манифест или чужой узел дают 0
 * функций, а не ошибку всего отчёта.
 */
async function functionsByUser(): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const [projects] = await longQuery()<Array<{ id: string; user_id: string }>>`
    SELECT id, user_id FROM ${T("projects")}
  `;
  const chunk = 16;
  for (let start = 0; start < projects.length; start += chunk) {
    const slice = projects.slice(start, start + chunk);
    await Promise.all(slice.map(async project => {
      const manifest = await readFunctionManifest(sandboxRootPath(project.id)).catch(() => null);
      if (!manifest) return;
      result.set(project.user_id, (result.get(project.user_id) ?? 0) + manifest.functions.length);
    }));
  }
  return result;
}
