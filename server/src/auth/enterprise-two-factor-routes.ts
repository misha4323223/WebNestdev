import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { attachSession } from "./auth.js";
import { getUser } from "./auth-store.js";
import { checkAuthRateLimit } from "./auth-rate-limit.js";
import { blockedMessageFor, getRestriction } from "../account/restriction-store.js";
import {
  enableTotp,
  isTotpEnabled,
  setupTotp,
  verifyLoginChallenge,
} from "./user-totp.js";

/**
 * Настройка обязательного TOTP до выдачи сессии.
 * Челлендж выдаётся только после верного пароля (см. `loginFactorStep`), поэтому
 * пароль повторно не спрашивается, а сессия появляется лишь после подтверждённого кода.
 */

const setupInput = z.object({ challenge: z.string().min(10).max(2000) });
const enableInput = z.object({
  challenge: z.string().min(10).max(2000),
  code: z.string().trim().min(6).max(32),
});

const EXPIRED = { error: "Время на ввод кода истекло. Войдите заново.", code: "TOTP_CHALLENGE_EXPIRED" };
const ALREADY_ENABLED = { error: "Двухфакторный вход уже включён. Войдите с кодом из приложения.", code: "TOTP_ALREADY_ENABLED" };

async function rateLimited(request: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply, key: string) {
  const rateLimit = await checkAuthRateLimit(request.ip, "login", key);
  if (rateLimit.allowed) return false;
  reply.header("Retry-After", String(rateLimit.retryAfter));
  void reply.code(429).send({ error: "Слишком много попыток входа. Попробуйте позже." });
  return true;
}

export async function registerEnterpriseTwoFactorRoutes(app: FastifyInstance) {
  /** Ключ для приложения-аутентификатора: шаг 1 настройки после верного пароля. */
  app.post("/api/auth/login/2fa/setup", async (request, reply) => {
    const body = setupInput.parse(request.body);
    const userId = verifyLoginChallenge(body.challenge);
    if (!userId) return reply.code(401).send(EXPIRED);
    if (await rateLimited(request, reply, "2fa-setup:" + userId)) return;
    const user = await getUser(userId);
    if (!user) return reply.code(401).send(EXPIRED);
    const restriction = await getRestriction(user.id);
    if (restriction) return reply.code(403).send({ error: blockedMessageFor(restriction), code: "ACCOUNT_BLOCKED" });
    if (await isTotpEnabled(user.id)) return reply.code(409).send(ALREADY_ENABLED);
    try {
      return await setupTotp(user.id, user.email);
    } catch (error) {
      if ((error as { code?: string }).code === "TOTP_ALREADY_ENABLED") return reply.code(409).send(ALREADY_ENABLED);
      throw error;
    }
  });

  /** Шаг 2: проверяем код, включаем TOTP и только теперь выдаём сессию. */
  app.post("/api/auth/login/2fa/enable", async (request, reply) => {
    const body = enableInput.parse(request.body);
    const userId = verifyLoginChallenge(body.challenge);
    if (!userId) return reply.code(401).send(EXPIRED);
    if (await rateLimited(request, reply, "2fa:" + userId)) return;
    const user = await getUser(userId);
    if (!user) return reply.code(401).send(EXPIRED);
    if (await isTotpEnabled(user.id)) return reply.code(409).send(ALREADY_ENABLED);
    const result = await enableTotp(user.id, body.code);
    if (!result) {
      return reply.code(400).send({ error: "Код не подошёл. Проверьте время на телефоне и попробуйте снова.", code: "INVALID_2FA_CODE" });
    }
    if (!(await attachSession(reply, user.id, request))) {
      return reply.code(403).send({ error: blockedMessageFor(await getRestriction(user.id)), code: "ACCOUNT_BLOCKED" });
    }
    return {
      user: { id: user.id, email: user.email, createdAt: user.createdAt },
      recoveryCodes: result.recoveryCodes,
    };
  });
}
