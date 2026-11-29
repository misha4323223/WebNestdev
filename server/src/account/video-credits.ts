import { randomUUID } from "node:crypto";
import { getPlatformEnv } from "../platform/platform-env.js";
import { creditPoolFor, type PlanId } from "./plans.js";
import { getCreditBudget, recordRunUsage } from "./usage-store.js";

/**
 * Кредиты за сгенерированное видео считаются по секундам, а не фиксированной ценой за ролик:
 * провайдеры берут деньги за каждую секунду, и минутный клип стоит в двенадцать раз дороже
 * пятисекундного. Ставка по умолчанию — 13 кредитов за секунду: это безубыток для Seedance 2
 * Mini (2,56 ₽/с при 1 кредите ≈ 0,198 ₽, то есть 12,9 кредита), самой дешёвой разумной модели.
 *
 * Ставка живёт в `PLATFORM_VIDEO_CREDITS_PER_SECOND`, потому что цена зависит от выбранной
 * модели: у Grok Imagine хватает 9 кредитов, у Kling 3.0 нужно 51, у Seedance 2 — 65. Меняется
 * без выкатки через `POST /api/admin/ai/video` вместе с моделью, чтобы смена модели на дорогую
 * не оставила видео в убытке.
 *
 * Как и у картинок, на бесплатном тарифе кредитов нет — там списывать нечего.
 */

export const DEFAULT_VIDEO_CREDITS_PER_SECOND = 13;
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
    },
    input.now ?? new Date(),
  );
  return credits;
}
