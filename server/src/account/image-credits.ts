import { randomUUID } from "node:crypto";
import { creditPoolFor, type PlanId } from "./plans.js";
import { getCreditBudget, recordRunUsage } from "./usage-store.js";

/**
 * Кредиты за сгенерированное изображение.
 *
 * Картинка не модель агента: у неё нет токенов, а цена провайдера зависит от модели и кадра.
 * Пользователю всё равно нужна одна понятная цифра, поэтому изображение стоит фиксированные
 * 10 кредитов независимо от того, кто его нарисовал — бесплатная модель или платный резерв
 * (резерв — страховка от отказа, а не другой товар).
 *
 * Десять кредитов — это около 1,4 ₽ по тарифу (1 кредит ≈ 0,124 ₽ при 8 000 кредитах за 990 ₽).
 * Поэтому резервная модель должна стоить платформе меньше этого: дорогой кадр (2 ₽ и выше)
 * при такой цене убыточен, и его место — в отдельной сетке цен, а не за фиксированные 10.
 *
 * На бесплатном тарифе кредитов нет вовсе (`creditPoolFor("free") = 0`) и работает дневной
 * лимит изображений: списывать там нечего, поэтому `imageCreditsFor` возвращает 0.
 */
export const IMAGE_CREDITS = 10;

/** Сколько кредитов стоит одно изображение на тарифе; 0 — кредитов у тарифа нет. */
export function imageCreditsFor(plan: PlanId): number {
  return creditPoolFor(plan) > 0 ? IMAGE_CREDITS : 0;
}

export type ImageCreditCheck = {
  /** Сколько кредитов будет списано за картинку; 0 — тариф считает дневным лимитом. */
  credits: number;
  /** Остаток бюджета после месячного пула и докупленных кредитов. */
  remaining: number;
};

/**
 * Проверка бюджета до генерации: отказ должен приходить до запроса к провайдеру, иначе
 * платформа заплатит за картинку, которую пользователю не отдадут.
 */
export async function imageCreditCheck(userId: string, plan: PlanId): Promise<ImageCreditCheck> {
  const credits = imageCreditsFor(plan);
  if (credits <= 0) return { credits: 0, remaining: 0 };
  const budget = await getCreditBudget(userId, plan);
  return { credits, remaining: budget.remaining };
}

/**
 * Списание за успешную картинку. Пишется той же строкой `model_usage`, что и запуски агента,
 * поэтому бюджет тарифа, история и админская аналитика видят изображения без отдельного счётчика.
 * Докупительные кредиты расходуются тем же правилом «сверх месячного лимита».
 *
 * `runId` с префиксом `image:` не совпадает с id запуска агента, поэтому повторная запись той же
 * картинки (повтор вызова) не складывается с первой.
 */
export async function chargeImageCredits(input: {
  userId: string;
  plan: PlanId;
  projectId: string;
  conversationId?: string;
  /** Имя модели провайдера — только для внутреннего лога, в публичную историю не попадает. */
  model: string;
  /** Компания и сотрудник: для отчёта о расходе кредитов компании. */
  organizationId?: string;
  actorId?: string;
  now?: Date;
}): Promise<number> {
  const credits = imageCreditsFor(input.plan);
  if (credits <= 0) return 0;
  await recordRunUsage(
    input.userId,
    {
      runId: "image:" + randomUUID(),
      projectId: input.projectId,
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      model: "image",
      modelId: "image",
      promptTokens: 0,
      completionTokens: 0,
      credits,
      estimated: false,
      kind: "image",
      ...(input.organizationId ? { organizationId: input.organizationId } : {}),
      ...(input.actorId ? { actorId: input.actorId } : {}),
    },
    input.now ?? new Date(),
  );
  return credits;
}
