import { randomUUID } from "node:crypto";
import { getPlatformEnv } from "../platform/platform-env.js";
import { creditPoolFor, type PlanId } from "./plans.js";
import { getCreditBudget, recordRunUsage } from "./usage-store.js";

/**
 * Кредиты за сгенерированное видео считаются по секундам, а не фиксированной ценой за ролик:
 * провайдеры берут деньги за каждую секунду, и минутный клип стоит в двенадцать раз дороже
 * пятисекундного. Ставка по умолчанию — 26 кредитов за секунду: столько стоила рабочая модель
 * сервиса при старом пуле (5,2 ₽/с при 1 кредите ≈ 0,198 ₽). После роста пула «Плюса» до 8 000
 * кредит стоит ≈ 0,141 ₽, поэтому 26 кредитов за секунду (≈ 3,7 ₽) ниже себестоимости 5,2 ₽/с:
 * ставку стоит поднять до 37 кредитов за секунду, иначе видео продаётся в убыток.
 *
 * Ставка одна на все модели: у платформы одна рабочая видео-модель, и выбор в списке не должен
 * менять цену ролика. Живёт она в `PLATFORM_VIDEO_CREDITS_PER_SECOND` и меняется без выкатки
 * через `POST /api/admin/ai/video`.
 *
 * Как и у картинок, на бесплатном тарифе кредитов нет — там списывать нечего.
 */

export const DEFAULT_VIDEO_CREDITS_PER_SECOND = 26;
/** Длительность, если инструмент её не назвал: столько же, сколько просят по умолчанию сервисы. */
export const DEFAULT_VIDEO_SECONDS = 5;

/** Ставка за секунду из панели; некорректное значение возвращает значение по умолчанию. */
export function videoCreditsPerSecond(): number {
  const raw = (getPlatformEnv("PLATFORM_VIDEO_CREDITS_PER_SECOND") ?? "").trim();
  if (!raw) return DEFAULT_VIDEO_CREDITS_PER_SECOND;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_VIDEO_CREDITS_PER_SECOND;
  return Math.round(value * 100) / 100;
}

/** Цена ролика на тарифе: 0 — кредитов у тарифа нет (бесплатный). */
export function videoCreditsFor(plan: PlanId, durationSeconds: number): number {
  if (creditPoolFor(plan) <= 0) return 0;
  const seconds = Math.max(1, Math.round(durationSeconds));
  return Math.max(1, Math.ceil(videoCreditsPerSecond() * seconds));
}

export type VideoCreditCheck = { credits: number; remaining: number };

/**
 * Проверка бюджета до запроса к провайдеру: ролик дорогой, и отказ после генерации означал бы,
 * что платформа заплатила за видео, которое пользователю не отдали.
 */
export async function videoCreditCheck(userId: string, plan: PlanId, durationSeconds: number): Promise<VideoCreditCheck> {
  const credits = videoCreditsFor(plan, durationSeconds);
  if (credits <= 0) return { credits: 0, remaining: 0 };
  const budget = await getCreditBudget(userId, plan);
  return { credits, remaining: budget.remaining };
}

/**
 * Списание за успешный ролик. Пишется той же строкой `model_usage`, что и запуски агента и
 * изображения, поэтому бюджет тарифа и история видят видео без отдельного счётчика.
 */
export async function chargeVideoCredits(input: {
  userId: string;
  plan: PlanId;
  projectId: string;
  durationSeconds: number;
  /** Компания и сотрудник: для отчёта о расходе кредитов компании. */
  organizationId?: string;
  actorId?: string;
  now?: Date;
}): Promise<number> {
  const credits = videoCreditsFor(input.plan, input.durationSeconds);
  if (credits <= 0) return 0;
  await recordRunUsage(
    input.userId,
    {
      runId: "video:" + randomUUID(),
      projectId: input.projectId,
      model: "video",
      modelId: "video",
      promptTokens: 0,
      completionTokens: 0,
      credits,
      estimated: false,
      kind: "video",
      ...(input.organizationId ? { organizationId: input.organizationId } : {}),
      ...(input.actorId ? { actorId: input.actorId } : {}),
    },
    input.now ?? new Date(),
  );
  return credits;
}
