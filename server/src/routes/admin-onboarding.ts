import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { periodStart } from "./admin-analytics.js";
import {
  listOnboardingAnswers,
  onboardingAnswerBreakdown,
  type OnboardingAnswerDimension,
} from "../account/onboarding-answers-store.js";

/**
 * Экран «Знакомство» в админ-приложении: кто приходит на платформу, зачем и откуда узнал.
 *
 * Ответы на вопросы знакомства до этого жили только в запросе к агенту и нигде не сохранялись.
 * Теперь они лежат в таблице `onboarding_answers` и отдаются здесь: страница ответов (свежие
 * сверху) плюс распределение по каждому вопросу за окно `days` — так видно не отдельные строки,
 * а состав аудитории.
 *
 * Только чтение. Контакты берутся из профиля, поэтому отдельного запроса на каждого человека
 * администратору делать не нужно.
 */

const querySchema = z.object({
  days: z.coerce.number().int().min(0).max(365).default(30),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  source: z.string().trim().max(80).optional(),
});

export type AdminOnboardingResponse = {
  days: number;
  since: string;
  total: number;
  rows: Array<{
    userId: string;
    name: string;
    email: string;
    role: string;
    level: string;
    build: string;
    goal: string;
    idea: string;
    projectName: string;
    source: string;
    createdAt: string;
    updatedAt: string;
  }>;
  breakdown: Record<OnboardingAnswerDimension, { label: string; count: number }[]>;
  sources: string[];
};

export async function registerAdminOnboardingRoutes(app: FastifyInstance) {
  app.get("/api/admin/onboarding", async (request: FastifyRequest, reply: FastifyReply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);

    const query = querySchema.parse(request.query);
    // `days: 0` — вся история: окно с датой «до нашей эры» ничего не отсекает.
    const since = query.days > 0 ? periodStart(query.days) : "0000-01-01";
    const [page, breakdown] = await Promise.all([
      listOnboardingAnswers({ since, source: query.source ?? "", limit: query.limit, offset: query.offset }),
      onboardingAnswerBreakdown(since),
    ]);
    return {
      days: query.days,
      since,
      total: page.total,
      rows: page.rows,
      breakdown,
      // Каталог источников для фильтра: список того, что реально выбрали, а не весь справочник.
      sources: breakdown.source.map(item => item.label),
    } satisfies AdminOnboardingResponse;
  });
}
