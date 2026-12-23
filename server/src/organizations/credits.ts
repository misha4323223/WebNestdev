import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { platformDay } from "../account/usage-week.js";
import { creditBalance, grantCredits } from "../billing/credit-store.js";
import { getTable, isPostgresEnabled, ydbQuery } from "../storage/pg.js";
import { discardTempFile } from "../storage/temp-file.js";
import { orgSubjectId } from "./subject.js";

/**
 * Расход кредитов компании по сотрудникам и проектам.
 *
 * Сам расход уже лежит в `model_usage` под subject `org:<id>` — оттуда его
 * читает бюджет и история. Здесь только разбивка для отчёта: кто из сотрудников
 * и какой проект потратили кредиты компании за месяц. Пишется по одной строке на
 * запуск (или картинку/видео), повтор с тем же `run_id` не удваивает расход.
 */
export type OrganizationCreditUsageKind = "agent" | "image" | "video";

export type OrganizationCreditUsageInput = {
  runId: string;
  projectId: string;
  actorId?: string;
  kind?: OrganizationCreditUsageKind;
  credits: number;
};

export type OrganizationCreditUsageSummary = {
  month: string;
  used: number;
  byActor: Map<string, number>;
  byProject: Map<string, number>;
};

type CreditUsageRow = {
  orgId: string;
  date: string;
  runId: string;
  projectId: string;
  actorId: string;
  kind: string;
  credits: number;
  createdAt: string;
};

const FILE = "organization-credit-usage.json";
const locks = new Map<string, Promise<unknown>>();

function usageFile(): string {
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), FILE);
}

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

async function readUsage(): Promise<CreditUsageRow[]> {
  try {
    const parsed = JSON.parse(await readFile(usageFile(), "utf8")) as unknown;
    return Array.isArray(parsed) ? parsed as CreditUsageRow[] : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    console.warn("[organizations] не удалось прочитать расход кредитов компании", error);
    return [];
  }
}

async function writeUsage(rows: CreditUsageRow[]): Promise<void> {
  const file = usageFile();
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(rows), { encoding: "utf8", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await discardTempFile(temp);
    throw error;
  }
}

export async function recordOrganizationCreditUsage(
  orgId: string,
  input: OrganizationCreditUsageInput,
  now = new Date(),
): Promise<void> {
  const credits = Math.max(0, Math.round(input.credits));
  if (!orgId || !input.runId || credits <= 0) return;
  const row: CreditUsageRow = {
    orgId,
    date: platformDay(now),
    runId: input.runId,
    projectId: input.projectId || "",
    actorId: input.actorId || "",
    kind: input.kind ?? "agent",
    credits,
    createdAt: now.toISOString(),
  };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("organization_credit_usage"))}
        (org_id, usage_date, run_id, project_id, actor_id, kind, credits, created_at)
      VALUES (${row.orgId}, ${row.date}, ${row.runId}, ${row.projectId}, ${row.actorId}, ${row.kind}, ${row.credits}, ${row.createdAt})
      ON CONFLICT (org_id, usage_date, run_id) DO NOTHING
    `;
    return;
  }
  await withLock("org-credit-usage", async () => {
    const rows = await readUsage();
    if (rows.some(item => item.orgId === row.orgId && item.date === row.date && item.runId === row.runId)) return;
    rows.push(row);
    await writeUsage(rows);
  });
}

/** Сводка расхода компании за календарный месяц (по Москве). */
export async function organizationCreditUsageSummary(
  orgId: string,
  now = new Date(),
): Promise<OrganizationCreditUsageSummary> {
  const month = platformDay(now).slice(0, 7);
  const byActor = new Map<string, number>();
  const byProject = new Map<string, number>();
  let used = 0;
  const add = (row: { projectId: string; actorId: string; credits: number }) => {
    const credits = Math.max(0, Math.round(Number(row.credits) || 0));
    if (credits <= 0) return;
    used += credits;
    if (row.actorId) byActor.set(row.actorId, (byActor.get(row.actorId) ?? 0) + credits);
    if (row.projectId) byProject.set(row.projectId, (byProject.get(row.projectId) ?? 0) + credits);
  };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<Array<{ project_id: string; actor_id: string; credits: number | string | bigint }>>`
      SELECT project_id, actor_id, credits
      FROM ${sql.identifier(getTable("organization_credit_usage"))}
      WHERE org_id = ${orgId} AND usage_date >= ${month + "-01"} AND usage_date <= ${month + "-31"}
    `;
    for (const row of rows) add({ projectId: row.project_id, actorId: row.actor_id, credits: Number(row.credits) });
    return { month, used, byActor, byProject };
  }
  for (const row of await readUsage()) {
    if (row.orgId !== orgId || !row.date.startsWith(month)) continue;
    add(row);
  }
  return { month, used, byActor, byProject };
}

/**
 * Начисление кредитов компании владельцем платформы. Кредиты ложатся в
 * `credit_ledger` под subject компании, не сгорают при смене месяца и
 * расходуются после месячного пула тарифа.
 */
export async function grantOrganizationCredits(
  orgId: string,
  credits: number,
  note = "",
  now = new Date(),
): Promise<{ balance: number; credits: number; id: string; note: string }> {
  const amount = Math.round(Number(credits));
  if (!Number.isInteger(amount) || amount < 1) throw new Error("Кредиты должны быть целым положительным числом");
  const subject = orgSubjectId(orgId);
  const id = "org-grant:" + randomUUID();
  await grantCredits(subject, amount, id, now);
  return { balance: await creditBalance(subject), credits: amount, id, note: note.trim().slice(0, 200) };
}
