import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireUser } from "../auth/auth.js";
import type { PlanId } from "../account/plans.js";
import { accountPlanFor } from "../billing/store.js";
import { creditPackById } from "../billing/credit-packs.js";
import { creditPriceRub, creditSettings } from "../billing/credit-settings.js";
import { createCreditPurchase, getCreditPurchase, markCreditPurchasePaid } from "../billing/credit-store.js";
import { isSameOriginRequest, sameOriginRefusal } from "../security/same-origin.js";
import {
  ANNUAL_MONTHS,
  buildPaymentUrl,
  planAnnualBasePriceRub,
  planAnnualDiscountPercent,
  planAnnualPriceRub,
  planBasePriceRub,
  planDiscountPercent,
  planPriceRub,
  publicPlans,
  resultSignatureBase,
  robokassaConfig,
  sameSignature,
  signValue,
} from "../billing/robokassa.js";
import { planDisplayName } from "../billing/plan-settings.js";
import {
  createPayment,
  getPayment,
  getSubscriptionRecord,
  isSubscriptionLive,
  markPaymentFailed,
  markPaymentPaid,
  setAutoRenew,
} from "../billing/store.js";
import {
  applyPromoRedemption,
  getPromoCode,
  promoReady,
  promoSecret,
  promoUsage,
  reservePromoRedemption,
} from "../billing/promo-codes.js";
import { promoPrice, promoRefusal, promoRefusalMessage, PromoRefusal } from "../billing/promo-rules.js";
import { verifyPromoToken } from "../billing/promo-token.js";
import { autoRenewRefusal, notifyCreditPurchasePaid, notifyPaymentPaid, reachableEmailFor } from "../billing/notify.js";
import { getDonationByInvoice, markDonationPaid } from "../support/donation-store.js";
import { rewardReferralForPayment } from "../referrals/reward.js";
import { notifyPaymentSucceeded } from "../push/events.js";

/**
 * Оплата подписки через Робокассу.
 *
 * Три двери, и у каждой своя роль:
 *   POST /api/billing/checkout      — браузер просит счёт, сервер отдаёт ссылку на оплату;
 *   POST /api/billing/robokassa/result — Робокасса подтверждает деньги (единственный источник правды);
 *   GET  /api/billing/robokassa/success|fail — браузер возвращается на сайт после оплаты.
 *
 * Возврат в браузере ничего не включает: `SuccessURL` открывается и при отмене на стороне
 * пользователя, поэтому тариф меняет только уведомление с верной подписью по паролю №2.
 */

const checkoutSchema = z.object({
  plan: z.enum(["pro", "team"]),
  /** Период оплаты: месяц или год. Год по умолчанию без скидки — скидку задаёт админка. */
  period: z.enum(["month", "year"]).optional(),
  /** Отдельное согласие на автопродление; без него счёт разовый. */
  autoRenew: z.boolean().optional(),
  /**
   * Токен из `/api/billing/promo/preview`. Сумму он не задаёт: сервер заново читает код и
   * считает цену, а токен лишь доказывает, что предпросмотр был для этого аккаунта и тарифа.
   */
  promoToken: z.string().trim().min(1).max(2048).optional(),
});
const renewSchema = z.object({ autoRenew: z.boolean() });
const creditCheckoutSchema = z.object({
  /** Новый клиент присылает количество; цену за него считает сервер по ставке за 1000. */
  credits: z.coerce.number().int("Количество кредитов — целое число")
    .min(1, "Количество кредитов должно быть больше нуля")
    .max(1_000_000, "Слишком много кредитов")
    .optional(),
  /** Старые клиенты присылают id пакета; его цена тоже считается по текущей ставке. */
  packId: z.string().trim().min(1).max(64).optional(),
}).strict().refine(value => (value.credits !== undefined) !== (value.packId !== undefined), {
  message: "Укажите количество кредитов",
});

type FormBody = Record<string, string | undefined>;

/**
 * Защита от CSRF для действий с деньгами.
 *
 * В production панель и API живут на одном домене, поэтому проверка Origin обязательна. В
 * разработке панель открыта на порту Vite и ходит в API через прокси: Origin (5173) и Host (8787)
 * там разные по определению, и строгая проверка отвергала бы каждый платёж из локальной панели.
 * Cookie сессии всё равно `SameSite=Lax`, так что межсайтовый POST её не получит.
 */
function crossSiteRefused(request: FastifyRequest) {
  if (process.env.NODE_ENV !== "production") return false;
  return !isSameOriginRequest(request);
}

/** Дата окончания в сообщении сервера: та же формулировка, что в личном кабинете. */
function renewalDateLabel(iso: string) {
  return new Date(iso).toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function publicSiteUrl(request: FastifyRequest) {
  const configured = (process.env.WEBNESTDEV_SITE_DOMAIN ?? "").trim().replace(/\/+$/, "");
  if (configured) return /^https?:\/\//i.test(configured) ? configured : "https://" + configured;
  const forwarded = request.headers["x-forwarded-proto"];
  const proto = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0].trim().toLowerCase() || request.protocol || "http";
  const host = (Array.isArray(request.headers["x-forwarded-host"]) ? request.headers["x-forwarded-host"][0] : request.headers["x-forwarded-host"]) || request.headers.host || "localhost:8787";
  return proto + "://" + host;
}

/**
 * Робокасса присылает уведомление формой (`application/x-www-form-urlencoded`), а Fastify по
 * умолчанию понимает только JSON. Разбор добавляется здесь, а не новой зависимостью: это несколько
 * строк стандартного `URLSearchParams`.
 */
function registerFormBody(app: FastifyInstance) {
  if (app.hasContentTypeParser("application/x-www-form-urlencoded")) return;
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_request, body, done) => {
    const text = typeof body === "string" ? body : body.toString("utf8");
    try {
      done(null, Object.fromEntries(new URLSearchParams(text)) as FormBody);
    } catch (error) {
      done(error as Error, undefined);
    }
  });
}

export async function registerBillingRoutes(app: FastifyInstance) {
  registerFormBody(app);

  /**
   * Счёт на оплату тарифа. Сумма берётся из каталога (или из ключа ROBOKASSA_PRICE_*), а не из
   * запроса: браузер не должен решать, сколько стоит подписка. А вот согласие на автопродление
   * приходит из запроса — это выбор человека, и без него счёт остаётся разовым.
   */
  app.post("/api/billing/checkout", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (crossSiteRefused(request)) return reply.code(403).send({ error: sameOriginRefusal() });
    const parsed = checkoutSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Выберите платный тариф: «Плюс» или «Премиум»" });
    const body = parsed.data;
    const config = robokassaConfig();
    if (!config.configured) {
      return reply.code(503).send({ error: "Оплата пока не подключена. Попробуйте позже." });
    }
    const period: "month" | "year" = body.period === "year" ? "year" : "month";
    const months = period === "year" ? ANNUAL_MONTHS : 1;
    // Сумму за год считает сервер: браузер может выбрать только период, а не цену.
    const baseAmount = period === "year" ? planAnnualBasePriceRub(body.plan) : planBasePriceRub(body.plan);
    const planAmount = period === "year" ? planAnnualPriceRub(body.plan) : planPriceRub(body.plan);
    if (!(planAmount > 0)) return reply.code(409).send({ error: "Для этого тарифа не задана цена" });
    let amount = planAmount;
    let promo: { codeId: string; discountPercent: number } | null = null;
    // Один и тот же тариф нельзя оплатить повторно, пока оплаченный период действует: иначе
    // срок молча сдвигается на месяц вперёд, и человек платит за то, чем ещё не пользуется.
    // Смена тарифа остаётся доступной — блокируется только повторная покупка текущего.
    const existingSubscription = await getSubscriptionRecord(user.id);
    if (existingSubscription && isSubscriptionLive(existingSubscription) && existingSubscription.plan === body.plan) {
      return reply.code(409).send({
        error: "Тариф «" + planDisplayName(body.plan) + "» уже активен до " + renewalDateLabel(existingSubscription.renewsAt) +
          ". Повторная оплата не нужна: докупите кредиты или дождитесь окончания периода.",
      });
    }
    if (body.autoRenew) {
      if (!config.recurring) {
        return reply.code(409).send({ error: "Автопродление сейчас недоступно. Продлить подписку можно вручную после окончания оплаченного периода." });
      }
      // Предупреждение о списании — часть автопродления: без почты включить его нельзя.
      const refusal = await autoRenewRefusal(user);
      if (refusal) return reply.code(409).send({ error: refusal });
    }
    // Отметка на сайте решает две вещи: попадёт ли в платёж `Recurring=true` и включится ли
    // продление у новой подписки. Магазин должен уметь периодические платежи, а согласие — быть.
    const autoRenew = Boolean(body.autoRenew && config.recurring);
    // Промокод перепроверяется здесь, а не принимается на слово из токена: между предпросмотром
    // и счётом код могли отключить, лимит — исчерпать, а скидку тарифа — изменить.
    if (body.promoToken) {
      if (!promoReady()) return reply.code(503).send({ error: "Промокоды пока не настроены" });
      const token = verifyPromoToken(body.promoToken, promoSecret());
      if (!token || token.userId !== user.id || token.plan !== body.plan) {
        return reply.code(409).send({ error: "Промокод устарел — проверьте его заново" });
      }
      const code = await getPromoCode(token.codeId);
      if (!code || code.discountPercent !== token.discountPercent) {
        return reply.code(409).send({ error: "Промокод изменился — проверьте его заново" });
      }
      const refusal = promoRefusal(code, body.plan, await promoUsage(code.id, user.id));
      if (refusal) return reply.code(409).send({ error: promoRefusalMessage(refusal) });
      // Скидки не складываются: действует большая из двух. Для года месячная скидка тарифа
      // уже внутри суммы, поэтому сравнивается годовая скидка с промокодом.
      amount = period === "year"
        ? Math.max(1, Math.round(planAmount * (100 - Math.max(planAnnualDiscountPercent(body.plan), code.discountPercent)) / 100))
        : promoPrice({
            baseAmount,
            planDiscountPercent: planDiscountPercent(body.plan),
            promoDiscountPercent: code.discountPercent,
          }).amount;
      promo = { codeId: code.id, discountPercent: code.discountPercent };
    }
    const payment = await createPayment({
      userId: user.id,
      plan: body.plan,
      amount,
      autoRenew,
      baseAmount: promo ? baseAmount : null,
      promoCodeId: promo?.codeId ?? null,
      promoDiscount: promo?.discountPercent ?? null,
      months,
    });
    // Счёт уже создан, поэтому у резерва есть InvId для ResultURL. Если код успели исчерпать
    // между проверкой и вставкой, платёж закрывается как failed и ссылка человеку не уходит.
    if (promo) {
      try {
        await reservePromoRedemption({
          codeId: promo.codeId,
          userId: user.id,
          invId: payment.invId,
          plan: body.plan,
          discountPercent: promo.discountPercent,
          baseAmount,
          amount,
        });
      } catch (error) {
        await markPaymentFailed(payment.invId);
        const reason = error instanceof PromoRefusal ? error.reason : "error";
        request.log.warn({ invId: payment.invId, codeId: promo.codeId, reason }, "billing: промокод не зарезервирован");
        return reply.code(409).send({
          error: error instanceof PromoRefusal
            ? promoRefusalMessage(error.reason)
            : "Не удалось применить промокод. Попробуйте ещё раз.",
        });
      }
    }
    const planName = planDisplayName(body.plan);
    // Для входа по телефону адрес аккаунта служебный: Robokassa не должна отправлять чек на
    // несуществующий ящик. Берём настоящую почту из контактов, а без неё поле не передаём.
    const email = await reachableEmailFor(user);
    const link = buildPaymentUrl({
      config,
      plan: body.plan,
      planName,
      invId: payment.invId,
      amount,
      description: "Подписка NestDev «" + planName + "», " + months + " мес.",
      ...(email ? { email } : {}),
      recurring: autoRenew,
      months,
    });
    request.log.info({ invId: payment.invId, plan: body.plan, amount, promoCodeId: promo?.codeId, test: config.testMode }, "billing: счёт создан");
    return {
      invId: payment.invId,
      paymentUrl: link.url,
      amount,
      period,
      months,
      currency: "RUB",
      test: config.testMode,
      ...(promo ? {
        discountPercent: promo.discountPercent,
        baseAmount,
        savings: Math.max(0, planAmount - amount),
      } : {}),
    };
  });

  /**
   * Счёт на докупку кредитов. Это разовый платёж, а не подписка: он не меняет тариф и не
   * включает автопродление. Докупленные кредиты зачисляются только после ResultURL.
   */
  app.post("/api/billing/credits/checkout", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (crossSiteRefused(request)) return reply.code(403).send({ error: sameOriginRefusal() });
    const parsed = creditCheckoutSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Укажите количество кредитов" });
    }
    const config = robokassaConfig();
    if (!config.configured) return reply.code(503).send({ error: "Оплата пока не подключена. Попробуйте позже." });
    const plan = await accountPlanFor(user.id);
    if (plan === "free") {
      return reply.code(409).send({ error: "Докупить кредиты можно на тарифе «Плюс» или «Премиум». Сначала оформите подписку." });
    }
    const settings = creditSettings();
    let credits: number;
    let packId: string;
    if (parsed.data.credits !== undefined) {
      credits = parsed.data.credits;
      packId = "custom";
    } else {
      const pack = creditPackById(parsed.data.packId ?? "");
      if (!pack) return reply.code(400).send({ error: "Такого пакета кредитов нет" });
      credits = pack.credits;
      packId = pack.id;
    }
    if (credits < settings.minCredits) {
      return reply.code(400).send({ error: "Минимальная докупка — " + settings.minCredits.toLocaleString("ru-RU") + " кредитов" });
    }
    if (credits > settings.maxCredits) {
      return reply.code(400).send({ error: "Максимум за одну докупку — " + settings.maxCredits.toLocaleString("ru-RU") + " кредитов" });
    }
    const amount = creditPriceRub(credits, settings);
    const purchase = await createCreditPurchase({
      userId: user.id,
      packId,
      credits,
      amount,
    });
    const email = await reachableEmailFor(user);
    const link = buildPaymentUrl({
      config,
      plan,
      planName: credits.toLocaleString("ru-RU") + " кредитов",
      invId: purchase.invId,
      amount,
      description: "Кредиты NestDev — " + credits.toLocaleString("ru-RU") + " шт.",
      kind: "credits",
      credits,
      ...(email ? { email } : {}),
    });
    request.log.info({ invId: purchase.invId, userId: user.id, packId, credits, amount }, "billing: счёт на кредиты создан");
    return {
      invId: purchase.invId,
      paymentUrl: link.url,
      amount,
      currency: "RUB",
      credits,
      packId,
      test: config.testMode,
    };
  });

  /**
   * Уведомление об успешной оплате. Порядок проверок важен: подпись, затем счёт, затем сумма.
   * `OK{InvId}` — единственный ответ, после которого Робокасса считает платёж доставленным.
   */
  app.post("/api/billing/robokassa/result", async (request, reply) => {
    reply.type("text/plain; charset=utf-8");
    const config = robokassaConfig();
    if (!config.configured) return reply.code(503).send("Payment is not configured");
    const body = (request.body ?? {}) as FormBody;
    const outSum = String(body.OutSum ?? "").trim();
    const invId = Number(body.InvId);
    const signature = String(body.SignatureValue ?? "");
    if (!outSum || !Number.isInteger(invId) || invId <= 0) return reply.code(400).send("Invalid notification");

    const expected = signValue(resultSignatureBase(outSum, invId, config.password2), config.hash);
    if (!sameSignature(expected, signature)) {
      request.log.warn({ invId }, "billing: уведомление с неверной подписью отклонено");
      return reply.code(400).send("Invalid signature");
    }

    // Один и тот же ResultURL принимает подписки, добровольные донаты и докупку кредитов:
    // счёт ищется во всех хранилищах, иначе оплата выглядела бы как неизвестное уведомление.
    const donation = await getDonationByInvoice(invId);
    const creditPurchase = donation ? null : await getCreditPurchase(invId);
    const payment = donation || creditPurchase ? null : await getPayment(invId);
    if (!donation && !creditPurchase && !payment) {
      request.log.error({ invId }, "billing: уведомление о неизвестном счёте");
      return reply.code(404).send("Unknown invoice");
    }
    // Сравнение сумм, а не строк: тестовый и боевой режимы печатают OutSum по-разному.
    const expectedAmount = donation ? donation.amount : creditPurchase ? creditPurchase.amount : payment!.amount;
    if (Math.abs(Number(outSum) - expectedAmount) > 0.01) {
      request.log.error({ invId, outSum, expected: expectedAmount }, "billing: сумма уведомления не совпала со счётом");
      return reply.code(400).send("Amount mismatch");
    }
    if (donation) {
      await markDonationPaid(invId);
      request.log.info({ invId, userId: donation.userId, amount: donation.amount }, "donation paid");
      void notifyPaymentSucceeded({
        userId: donation.userId,
        planName: "Поддержка проекта",
        amountRub: donation.amount,
        invId,
      });
      return "OK" + invId;
    }
    if (creditPurchase) {
      const result = await markCreditPurchasePaid(invId);
      request.log.info({ invId, userId: creditPurchase.userId, credits: creditPurchase.credits, alreadyPaid: result?.alreadyPaid }, "billing: оплата кредитов подтверждена");
      if (result && !result.alreadyPaid) {
        void notifyPaymentSucceeded({
          userId: creditPurchase.userId,
          planName: "Кредиты",
          amountRub: creditPurchase.amount,
          invId,
        });
        void notifyCreditPurchasePaid({
          userId: creditPurchase.userId,
          credits: creditPurchase.credits,
          amount: creditPurchase.amount,
          invId,
        }).then(sent => {
          if (!sent) request.log.info({ invId, userId: creditPurchase.userId }, "billing: письмо о кредитах не отправлено — у аккаунта нет почты");
        }).catch(error => {
          request.log.error({ invId }, "billing: письмо о кредитах не ушло: " + (error instanceof Error ? error.message : String(error)));
        });
      }
      return "OK" + invId;
    }
    // Ветка выше уже вернула ответ для доната, значит здесь счёт подписки. Проверка нужна
    // только для типов: без неё TypeScript не знает, что payment найден проверкой выше.
    if (!payment) return reply.code(404).send("Unknown invoice");

    const result = await markPaymentPaid(invId);
    if (result?.alreadyPaid) request.log.info({ invId }, "billing: повторное уведомление, платёж уже закрыт");
    else request.log.info({ invId, plan: payment.plan, userId: payment.userId, until: result?.subscription.renewsAt }, "billing: оплата подтверждена");
    // Резерв промокода превращается в применение только здесь: до подтверждения денег код
    // лишь занят. Ошибка записи не отменяет ответ Робокассе — свипер сверит резерв по платежу.
    if (result && !result.alreadyPaid && payment.promoCodeId) {
      try {
        await applyPromoRedemption(invId);
      } catch (error) {
        request.log.error({ invId, codeId: payment.promoCodeId }, "billing: применение промокода не записалось: " + (error instanceof Error ? error.message : String(error)));
      }
    }
    // Реферальная награда — тоже после подтверждения денег и только один раз на приглашение.
    // Ошибка начисления не меняет ответ Робокассе: платёж уже закрыт, повтор доставит уведомление.
    if (result && !result.alreadyPaid) {
      try {
        const reward = await rewardReferralForPayment({ userId: payment.userId, invId });
        if (reward) {
          request.log.info({ invId, inviter: reward.inviterUserId, inviterCredits: reward.inviterCredits, invitedCredits: reward.invitedCredits }, "referral: награда начислена");
        }
      } catch (error) {
        request.log.error({ invId }, "referral: награда не начислена: " + (error instanceof Error ? error.message : String(error)));
      }
    }
    // Письмо об оплате — отдельный шаг после подтверждения денег: Робокасса ждёт `OK`, и отказ
    // почты не должен менять ответ ей. Ошибка письма видна в логе, платёж уже закрыт.
    if (result && !result.alreadyPaid) {
      void notifyPaymentSucceeded({
        userId: payment.userId,
        planName: planDisplayName(payment.plan),
        amountRub: payment.amount,
        invId,
      });
      void notifyPaymentPaid({
        userId: payment.userId,
        plan: payment.plan,
        amount: payment.amount,
        invId,
        renewsAt: result.subscription.renewsAt,
        autoRenew: result.subscription.autoRenew,
      }).then(sent => {
        if (!sent) request.log.info({ invId, userId: payment.userId }, "billing: письмо об оплате не отправлено — у аккаунта нет почты");
      }).catch(error => {
        request.log.error({ invId }, "billing: письмо об оплате не ушло: " + (error instanceof Error ? error.message : String(error)));
      });
    }
    return "OK" + invId;
  });

  /**
   * Возврат браузера. Это только редирект на панель с отметкой: тариф уже включён (или ещё нет)
   * серверным уведомлением, и страница сама перечитает `/api/billing`.
   */
  app.get("/api/billing/robokassa/success", async (request, reply) => {
    const inv = Number((request.query as FormBody | undefined)?.InvId);
    const suffix = Number.isInteger(inv) && inv > 0 ? "&inv=" + inv : "";
    return reply.redirect(publicSiteUrl(request) + "/?payment=success" + suffix);
  });
  app.get("/api/billing/robokassa/fail", async (request, reply) => {
    const inv = Number((request.query as FormBody | undefined)?.InvId);
    const suffix = Number.isInteger(inv) && inv > 0 ? "&inv=" + inv : "";
    return reply.redirect(publicSiteUrl(request) + "/?payment=fail" + suffix);
  });

  /** Автопродление: выключается и включается человеком, а не платежом. */
  app.post("/api/billing/subscription", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (crossSiteRefused(request)) return reply.code(403).send({ error: sameOriginRefusal() });
    const body = renewSchema.parse(request.body ?? {});
    const config = robokassaConfig();
    const record = await getSubscriptionRecord(user.id);
    const live = Boolean(record && isSubscriptionLive(record));
    if (body.autoRenew) {
      if (!config.recurring) {
        return reply.code(409).send({ error: "Автопродление сейчас недоступно. Продлить подписку можно вручную после окончания оплаченного периода." });
      }
      // Тот же порядок, что в счёте: продление включается только там, где человека можно предупредить.
      const refusal = await autoRenewRefusal(user);
      if (refusal) return reply.code(409).send({ error: refusal });
      if (live) {
        // Первый платёж без Recurring=true не открыл серию в Робокассе: повторное списание с него
        // не уйдёт. Включить продление можно только при оплате нового периода с этой галочкой.
        const parent = await getPayment(record!.parentInvId);
        if (!parent || parent.status !== "paid" || !parent.autoRenew) {
          return reply.code(409).send({ error: "Автопродление можно включить только при оплате нового периода: отметьте галочку «Автопродление» в окне оплаты." });
        }
      }
    }
    if (!live) return reply.code(404).send({ error: "Платной подписки нет — сначала оплатите тариф" });
    const updated = await setAutoRenew(user.id, body.autoRenew);
    if (!updated) return reply.code(404).send({ error: "Платной подписки нет — сначала оплатите тариф" });
    return { subscription: updated };
  });

  /** Каталог с ценами: интерфейс не хранит суммы у себя. */
  app.get("/api/billing/plans", async () => ({ plans: publicPlans() }));
}

export type { PlanId };
