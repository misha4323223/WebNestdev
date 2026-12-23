import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { getTable, isPostgresEnabled, ydbQuery } from "../storage/pg.js";

/**
 * Настройки оплаты компаний: реквизиты продавца (самозанятый), тарифы для
 * компаний и льготный период. Хранятся отдельно от организаций: это один
 * профиль платформы, а не данные конкретной компании.
 */

export type CompanySeller = {
  fullName: string;
  inn: string;
  statusText: string;
  address: string;
  bankName: string;
  bik: string;
  correspondentAccount: string;
  settlementAccount: string;
  email: string;
  phone: string;
  vatNote: string;
};

/** Уровень тарифа компании: от него берутся хранилище, база, функции и возможности. */
export type CompanyPlanLevel = "pro" | "team" | "enterprise";

/** Кредиты компании по умолчанию, если старое сохранённое поле пустое. */
export const DEFAULT_PLAN_CREDITS: Record<CompanyPlanLevel, number> = { pro: 8_000, team: 16_000, enterprise: 32_000 };

/** Уровень тарифа компании из сохранённых настроек; неизвестное значение становится «Плюсом». */
export function companyPlanLevel(value: unknown): CompanyPlanLevel {
  return value === "team" ? "team" : value === "enterprise" ? "enterprise" : "pro";
}

export type CompanyPlan = {
  id: string;
  name: string;
  description: string;
  monthlyPriceRub: number;
  yearlyPriceRub: number;
  seats: number;
  /** Сколько проектов входит в тариф; 0 — без ограничения. */
  projects: number;
  /** Уровень лимитов платформы: «Плюс», «Премиум» или «Интерпрайз». */
  level: CompanyPlanLevel;
  /** Месячный пул кредитов компании; 0 — без кредитов на ИИ. */
  creditsPerMonth: number;
  active: boolean;
};

export type CompanyBillingSettings = {
  seller: CompanySeller;
  plans: CompanyPlan[];
  graceDays: number;
  updatedAt: string;
};

/**
 * Данные продавца: ФИО и налоговая информация взяты из юридических документов,
 * банковские реквизиты указал владелец платформы (Сбербанк, Тульское отделение № 8604).
 */
export const DEFAULT_SELLER: CompanySeller = {
  fullName: "Пимашин Михаил Игоревич",
  inn: "711612442203",
  statusText: "Самозанятый (налог на профессиональный доход)",
  address: "Тульская обл., г. Донской",
  bankName: "ТУЛЬСКОЕ ОТДЕЛЕНИЕ N8604 ПАО СБЕРБАНК",
  bik: "047003608",
  correspondentAccount: "30101810300000000608",
  settlementAccount: "40817810766210031760",
  email: "nestdev@mail.ru",
  phone: "+7 953 181-41-36",
  vatNote: "НДС не облагается (применяется налог на профессиональный доход)",
};

/** Тарифы по умолчанию пустые: цены задаёт владелец платформы, выдумывать их нельзя. */
export const DEFAULT_PLANS: CompanyPlan[] = [];

export const DEFAULT_GRACE_DAYS = 3;

/** Пояснение для владельца: какие поля взяты из документов, а какие он заполняет сам. */
export const SELLER_SOURCE_NOTE = "ФИО, ИНН, налоговый статус, город, email, телефон и оговорка про НДС взяты из юридических документов NestDev (src/lib/legal.ts). Банк, БИК, корр. и расчётный счёт указал владелец платформы.";

const FILE = "company-billing-settings.json";

function settingsFile(): string {
  return path.join(process.env.WEBNESTDEV_DATA_DIR ?? path.resolve(".webnestdev"), FILE);
}

function cleanSeller(value: Partial<CompanySeller> | undefined): CompanySeller {
  const source = value ?? {};
  const text = (key: keyof CompanySeller) => typeof source[key] === "string" ? (source[key] as string).trim() : "";
  return {
    fullName: text("fullName") || DEFAULT_SELLER.fullName,
    inn: (text("inn") || DEFAULT_SELLER.inn).replace(/\D/g, ""),
    statusText: text("statusText") || DEFAULT_SELLER.statusText,
    address: text("address") || DEFAULT_SELLER.address,
    bankName: text("bankName") || DEFAULT_SELLER.bankName,
    bik: (text("bik") || DEFAULT_SELLER.bik).replace(/\D/g, ""),
    correspondentAccount: (text("correspondentAccount") || DEFAULT_SELLER.correspondentAccount).replace(/\D/g, ""),
    settlementAccount: (text("settlementAccount") || DEFAULT_SELLER.settlementAccount).replace(/\D/g, ""),
    email: text("email") || DEFAULT_SELLER.email,
    phone: text("phone") || DEFAULT_SELLER.phone,
    vatNote: text("vatNote") || DEFAULT_SELLER.vatNote,
  };
}

function cleanPlans(value: unknown): CompanyPlan[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const raw = item as Record<string, unknown>;
    const id = typeof raw.id === "string" ? raw.id.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "") : "";
    const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 80) : "";
    if (!id || !name || id === "pilot" || id === "manual") return [];
    const int = (key: string, fallback: number) => {
      const parsed = Number(raw[key]);
      return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : fallback;
    };
    const level: CompanyPlanLevel = companyPlanLevel(raw.level);
    return [{
      id,
      name,
      description: typeof raw.description === "string" ? raw.description.trim().slice(0, 300) : "",
      monthlyPriceRub: int("monthlyPriceRub", 0),
      yearlyPriceRub: int("yearlyPriceRub", 0),
      seats: Math.max(1, int("seats", 1)),
      projects: int("projects", 0),
      level,
      creditsPerMonth: int("creditsPerMonth", DEFAULT_PLAN_CREDITS[level]),
      active: raw.active !== false,
    }];
  });
}

function normalizeSettings(value: {
  seller?: Partial<CompanySeller>;
  plans?: unknown;
  graceDays?: unknown;
  updatedAt?: string;
} | null | undefined): CompanyBillingSettings {
  const grace = Number(value?.graceDays);
  return {
    seller: cleanSeller(value?.seller),
    plans: cleanPlans(value?.plans),
    graceDays: Number.isInteger(grace) && grace >= 0 && grace <= 30 ? grace : DEFAULT_GRACE_DAYS,
    updatedAt: typeof value?.updatedAt === "string" && value.updatedAt ? value.updatedAt : new Date(0).toISOString(),
  };
}

export async function getCompanyBillingSettings(): Promise<CompanyBillingSettings> {
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    const [rows] = await sql<Array<{ seller_json: string; plans_json: string; grace_days: number | string; updated_at: unknown }>>`
      SELECT seller_json, plans_json, grace_days, updated_at
      FROM ${sql.identifier(getTable("platform_company_billing"))}
      WHERE id = 'settings'
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) return normalizeSettings(null);
    let seller: Partial<CompanySeller> | undefined;
    let plans: unknown;
    try { seller = JSON.parse(row.seller_json || "{}") as Partial<CompanySeller>; } catch {}
    try { plans = JSON.parse(row.plans_json || "[]"); } catch {}
    return normalizeSettings({
      seller,
      plans: plans as CompanyPlan[],
      graceDays: Number(row.grace_days),
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at ?? ""),
    });
  }
  try {
    const parsed = JSON.parse(await readFile(settingsFile(), "utf8")) as Partial<CompanyBillingSettings>;
    return normalizeSettings(parsed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return normalizeSettings(null);
    console.warn("[organizations] не удалось прочитать настройки оплаты компаний", error);
    return normalizeSettings(null);
  }
}

export async function saveCompanyBillingSettings(input: {
  seller?: Partial<CompanySeller>;
  plans?: unknown;
  graceDays?: unknown;
}): Promise<CompanyBillingSettings> {
  const current = await getCompanyBillingSettings();
  const next: CompanyBillingSettings = {
    seller: cleanSeller(input.seller ? { ...current.seller, ...input.seller } : current.seller),
    plans: input.plans !== undefined ? cleanPlans(input.plans) : current.plans,
    graceDays: input.graceDays !== undefined
      ? (Number.isInteger(Number(input.graceDays)) && Number(input.graceDays) >= 0 && Number(input.graceDays) <= 30 ? Number(input.graceDays) : current.graceDays)
      : current.graceDays,
    updatedAt: new Date().toISOString(),
  };
  if (isPostgresEnabled()) {
    const sql = ydbQuery();
    await sql`
      INSERT INTO ${sql.identifier(getTable("platform_company_billing"))} (id, seller_json, plans_json, grace_days, updated_at)
      VALUES ('settings', ${JSON.stringify(next.seller)}, ${JSON.stringify(next.plans)}, ${next.graceDays}, ${next.updatedAt})
      ON CONFLICT (id) DO UPDATE SET
        seller_json = EXCLUDED.seller_json,
        plans_json = EXCLUDED.plans_json,
        grace_days = EXCLUDED.grace_days,
        updated_at = EXCLUDED.updated_at
    `;
    return next;
  }
  const file = settingsFile();
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(next, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(temp, file);
  return next;
}

/** Какие обязательные поля продавца не заполнены: нужно для печати счёта. */
export function sellerMissingFields(seller: CompanySeller): string[] {
  const missing: string[] = [];
  if (seller.fullName.trim().length < 3) missing.push("ФИО");
  if (!/^\d{10}(\d{2})?$/.test(seller.inn)) missing.push("ИНН");
  if (!seller.bankName.trim()) missing.push("банк");
  if (!/^\d{9}$/.test(seller.bik)) missing.push("БИК");
  if (!/^\d{20}$/.test(seller.correspondentAccount)) missing.push("корр. счёт");
  if (!/^\d{20}$/.test(seller.settlementAccount)) missing.push("расчётный счёт");
  return missing;
}

export function isSellerReady(seller: CompanySeller): boolean {
  return sellerMissingFields(seller).length === 0;
}

export function activePlans(settings: CompanyBillingSettings): CompanyPlan[] {
  return settings.plans.filter(plan => plan.active);
}

export function planById(settings: CompanyBillingSettings, planId: string): CompanyPlan | null {
  return settings.plans.find(plan => plan.id === planId) ?? null;
}

export function priceForPlan(plan: CompanyPlan, period: "month" | "year"): number {
  if (period === "year") return plan.yearlyPriceRub > 0 ? plan.yearlyPriceRub : plan.monthlyPriceRub * 12;
  return plan.monthlyPriceRub;
}

export function periodMonths(period: "month" | "year"): number {
  return period === "year" ? 12 : 1;
}
