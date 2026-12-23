import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { attachSession, requireUser } from "../auth/auth.js";
import { getUser } from "../auth/auth-store.js";
import { checkAuthRateLimit } from "../auth/auth-rate-limit.js";
import { blockedMessageFor, getRestriction } from "../account/restriction-store.js";
import { accountPlanFor } from "../billing/store.js";
import { planRequiresTwoFactor } from "./enterprise-two-factor.js";
import {
  createLoginChallenge,
  disableTotp,
  enableTotp,
  getTotpStatus,
  isTotpEnabled,
  setupTotp,
  verifyLoginChallenge,
  verifyUserSecondFactor,
} from "./user-totp.js";

const codeInput = z.object({ code: z.string().trim().min(6).max(32) });
const challengeInput = z.object({ challenge: z.string().min(10).max(2000), code: z.string().trim().min(6).max(32) });

/** Вторая ступень входа: вызывается из `/api/auth/login`, когда у аккаунта включён TOTP. */
export async function completeTwoFactorLogin(
  request: import("fastify").FastifyRequest,
  reply: import("fastify").FastifyReply,
  body: { challenge: string; code: string },
) {
  const userId = verifyLoginChallenge(body.challenge);
  if (!userId) {
    return reply.code(401).send({ error: "Время на ввод кода истекло. Войдите заново.", code: "TOTP_CHALLENGE_EXPIRED" });
  }
  // Счётчик по аккаунту из челленджа: общий ключ «2fa» на всех блокировал бы вход другим людям.
  const rateLimit = await checkAuthRateLimit(request.ip, "login", "2fa:" + userId);
  if (!rateLimit.allowed) {
    reply.header("Retry-After", String(rateLimit.retryAfter));
    return reply.code(429).send({ error: "Слишком много попыток входа. Попробуйте позже." });
  }
  const user = await getUser(userId);
  if (!user || !(await isTotpEnabled(userId))) {
    return reply.code(401).send({ error: "Двухфакторный вход не настроен.", code: "TOTP_NOT_ENABLED" });
  }
  if (!(await verifyUserSecondFactor(userId, body.code))) {
    return reply.code(401).send({ error: "Неверный код двухфакторной аутентификации.", code: "INVALID_2FA_CODE" });
  }
  if (!(await attachSession(reply, user.id, request))) {
    return reply.code(403).send({ error: blockedMessageFor(await getRestriction(user.id)) });
  }
  return { user: { id: user.id, email: user.email, createdAt: user.createdAt } };
}

/** Проверка, нужен ли второй фактор после верного пароля. Экспорт для маршрута входа. */
export { createLoginChallenge, isTotpEnabled };

export async function registerUserTotpRoutes(app: FastifyInstance) {
  app.post("/api/auth/login/2fa", async (request, reply) => {
    const body = challengeInput.parse(request.body);
    return completeTwoFactorLogin(request, reply, body);
  });

  app.get("/api/account/2fa", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const required = planRequiresTwoFactor(await accountPlanFor(user.id));
    return { ...(await getTotpStatus(user.id)), required };
  });

  app.post("/api/account/2fa/setup", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    try {
      return await setupTotp(user.id, user.email);
    } catch (error) {
      if ((error as { code?: string }).code === "TOTP_ALREADY_ENABLED") {
        return reply.code(409).send({ error: "Двухфакторный вход уже включён.", code: "TOTP_ALREADY_ENABLED" });
      }
      throw error;
    }
  });

  app.post("/api/account/2fa/enable", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const body = codeInput.parse(request.body);
    const result = await enableTotp(user.id, body.code);
    if (!result) {
      return reply.code(400).send({ error: "Код не подошёл. Проверьте время на телефоне и попробуйте снова.", code: "INVALID_2FA_CODE" });
    }
    return { enabled: true, recoveryCodes: result.recoveryCodes };
  });

  app.post("/api/account/2fa/disable", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    // На «Интерпрайзе» второй фактор обязателен: выключить его нельзя даже с верным кодом.
    if (planRequiresTwoFactor(await accountPlanFor(user.id))) {
      return reply.code(403).send({
        error: "На тарифе «Интерпрайз» двухфакторный вход обязателен. Отключить его нельзя.",
        code: "TWO_FACTOR_REQUIRED",
      });
    }
    const body = codeInput.parse(request.body);
    if (!(await disableTotp(user.id, body.code))) {
      return reply.code(400).send({ error: "Неверный код. Двухфакторный вход не отключён.", code: "INVALID_2FA_CODE" });
    }
    return { enabled: false };
  });
}
