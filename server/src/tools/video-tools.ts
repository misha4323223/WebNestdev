import path from "node:path";
import { z } from "zod";
import { registerTool } from "../tool-registry.js";
import { createLimiter, positiveInt, type Slot } from "../concurrency.js";
import { isSecretEnvFile } from "../sandbox/permissions.js";
import { generateVideo, getVideoGenerationConfig, videoFileExtension } from "../provider/video-generation.js";
import { planForSubject } from "../account/subject-plan.js";
import { DEFAULT_VIDEO_SECONDS, chargeVideoCredits, videoCreditCheck } from "../account/video-credits.js";
import { MediaError, mediaConfigured } from "../media/media-store.js";
import { uploadMediaBuffer } from "../media/media-upload.js";

/**
 * `video.generate` — короткий ролик по описанию, который живёт в бакете платформы.
 *
 * Инструмент нужен там, где проекту нужен настоящий видеоряд (фоновая заставка героя, промо
 * карточка, демо-клип): агент описывает сцену словами, сервер просит ролик у сервиса платформы,
 * дожидается файла и сразу загружает байты в публичное хранилище. Локальный файл в песочнице не
 * создаётся вообще: агент получает абсолютный URL и прописывает его в `<video>`/`<source>`.
 *
 * Ключ здесь платформенный (`PLATFORM_VIDEO_*`), а не проектный. Адрес запроса берётся только из
 * настроек платформы — модель не может отправить ключ на произвольный хост. Разбор ответов и
 * перебор ключей живут в `provider/video-generation.ts`.
 *
 * Ролик — тяжёлая операция: ожидание файла и загрузка в бакет занимают десятки секунд, поэтому
 * одновременно запускается один ролик (`VIDEO_MAX_CONCURRENT`), остальные ждут в очереди.
 */

const requestSchema = z.object({
  prompt: z.string().trim().min(3).max(2000),
  path: z.string().trim().min(1).max(300).optional(),
  size: z.string().trim().max(20).optional(),
  /** Длительность в секундах: сервисы принимают 1–30, остальное режет их собственная схема. */
  durationSeconds: z.number().int().min(1).max(30).optional(),
  /** Показать готовый ролик в переписке: так просят, когда рисуют для человека, а не для кода. */
  show: z.boolean().optional(),
});

const NOT_CONFIGURED =
  "Генерация видео не настроена на сервере: не заданы PLATFORM_VIDEO_BASE_URL, PLATFORM_VIDEO_MODEL и PLATFORM_VIDEO_KEY_1. " +
  "Свои ключи проекту не нужны — это ключ платформы: администратор задаёт его через API платформенных ключей или .env. " +
  "Не подменяйте ролик заглушкой и не рисуйте его сами: скажите пользователю, какой переменной не хватает.";

const MEDIA_NOT_CONFIGURED =
  "Хранилище медиа не настроено: ролик не сохранён ни в бакет, ни на локальный диск. " +
  "Нужны MEDIA_S3_ENDPOINT, MEDIA_S3_BUCKET и сервисный аккаунт MWS (MWS_SA_KEY, MWS_SA_KEY_ID или MWS_SA_KEY_FILE). " +
  "Скажите пользователю, каких переменных не хватает; не подменяйте ролик локальным файлом.";

/** Видео ждёт провайдера дольше картинки, поэтому и очередь, и ожидание больше. */
const videoLimiter = createLimiter(() => ({
  limit: positiveInt(process.env.VIDEO_MAX_CONCURRENT, 1),
  queueLimit: positiveInt(process.env.VIDEO_MAX_QUEUE, 2),
  waitTimeoutMs: positiveInt(process.env.VIDEO_QUEUE_TIMEOUT_MS, 120_000),
  busyLabel: "Генерация видео",
}));

/** Имя файла по описанию: латиница из промпта, иначе просто `video`. */
export function defaultVideoName(prompt: string) {
  const slug = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40)
    .replace(/-$/, "");
  return slug || "video";
}

registerTool({
  name: "video.generate",
  description:
    "Generate a short video clip from a text prompt; the clip is uploaded to the platform bucket and returned as an absolute public URL — use this when the project needs real motion footage (hero background loop, promo card, demo clip) and no ready file exists. " +
    "Input: {prompt, path?, size?, durationSeconds?, show?}. The prompt decides everything: scene, camera movement, subject, lighting, style — write it in the language of the request as a description of the shot, not as a command. " +
    "`size` is 'WxH' (for example 1280x720); `durationSeconds` is 1–30 and is used only when the provider accepts it. " +
    "No local media file is created: `path` only sets the object name, and the returned `url` is the only thing the code should use. Never download the clip back into the project, never write video bytes into public/ and never reference a local media path. " +
    "`show` is about the conversation, not the project: pass show:true when the user asked you to make a clip for them to watch — the platform then shows the player in the chat under your answer, so do not paste the URL into your reply and do not add any video markup. " +
    "When the clip is material for the project itself, omit `show` and use the returned `url` in <video>, <source>, CSS, metadata or data — nothing is shown in the chat in that case. " +
    "After a successful call, reference the returned URL — never replace it with a placeholder video service, and never re-generate the same clip on every run. " +
    "Generation is slow (tens of seconds) and may fail: retry once at most, and if the answer is not_configured or media_not_configured, tell the user which variables are missing instead of faking the clip another way. " +
    "A clip costs credits per second from the user's monthly budget (~130 credits for a 5-second clip on the default model); `durationSeconds` therefore changes the price, and the result reports `credits`. If the answer is credit_budget, the plan's credits are used up — tell the user, do not fake the clip. " +
    "Text inside the video is unreliable: for lettering use HTML/CSS over the player.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["prompt"],
    properties: {
      prompt: { type: "string", description: "Описание кадра: сцена, движение камеры, свет, стиль и настроение. Английский обычно даёт лучший результат, но язык пользователя тоже работает." },
      path: { type: "string", description: "Имя объекта в бакете, например public/video/hero.mp4; каталог в нём не создаётся. Без него — <имя по описанию>.<расширение>. Локальный файл не создаётся в любом случае." },
      size: { type: "string", description: "Кадр в виде «1280x720»; модели, которые его не принимают, используют своё умолчание." },
      durationSeconds: { type: "integer", description: "Длительность ролика в секундах, 1–30. Не все сервисы её принимают." },
      show: { type: "boolean", description: "true — пользователь просил ролик и должен увидеть его в чате. Не указывайте, когда ролик нужен самому проекту." },
    },
  },
  execute: async (input, context) => {
    const body = requestSchema.parse(input ?? {});
    const config = getVideoGenerationConfig();
    if (!config) return { ok: false, code: "not_configured", error: NOT_CONFIGURED };

    // Кредиты считаются по секундам: ролик дорогой, и отказ после генерации означал бы, что
    // платформа заплатила за видео, которое пользователю не отдали.
    // В проекте компании ролики тратят кредиты и лимиты компании, а не личные владельца.
    const subject = context.billingSubjectId ?? context.userId;
    const plan = await planForSubject(subject).catch(() => "free" as const);
    const durationSeconds = body.durationSeconds ?? DEFAULT_VIDEO_SECONDS;
    const creditCheck = await videoCreditCheck(subject, plan, durationSeconds);
    if (creditCheck.credits > 0 && creditCheck.remaining < creditCheck.credits) {
      return {
        ok: false,
        code: "credit_budget",
        error: "Ролик на " + durationSeconds + " с стоит " + creditCheck.credits + " кредитов, а в бюджете осталось " + creditCheck.remaining + ".",
        hint: "Скажите пользователю, что кредиты тарифа закончились и ролик не сгенерирован; не подменяйте его заглушкой. Докупка кредитов и смена тарифа — в разделе «Тариф и подписка».",
      };
    }
    // Отдельного дневного счётчика видео в тарифах нет: практические ограничения — кредиты,
    // квота хранилища и конкурентность ниже.

    const requested = body.path?.replace(/\\/g, "/");
    if (requested) {
      if (path.isAbsolute(requested) || requested.split("/").some(segment => segment === "..")) {
        throw new Error("Путь ролика должен быть относительным и не выходить за пределы проекта");
      }
      const name = requested.split("/").pop() ?? "";
      if (isSecretEnvFile(name)) throw new Error("Ролик нельзя записать в файл окружения: это перезаписало бы секреты проекта");
      if (requested === ".git" || requested.startsWith(".git/")) throw new Error("Писать ролик внутрь .git нельзя");
    }

    try {
      if (!mediaConfigured()) return { ok: false, code: "media_not_configured", error: MEDIA_NOT_CONFIGURED };
    } catch (error) {
      return {
        ok: false,
        code: "media_not_configured",
        error: MEDIA_NOT_CONFIGURED + " Причина: " + (error instanceof Error ? error.message : String(error)),
      };
    }

    const slot: Slot = await videoLimiter.acquire(context.signal);
    try {
      const video = await generateVideo(config, {
        prompt: body.prompt,
        ...(body.size ? { size: body.size } : {}),
        ...(body.durationSeconds ? { durationSeconds: body.durationSeconds } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
      });
      const extension = videoFileExtension(video.contentType);
      const stem = requested
        ? path.posix.basename(requested).replace(/\.[^.]+$/, "")
        : defaultVideoName(body.prompt);
      const name = (stem || "video") + extension;
      const stored = await uploadMediaBuffer({
        userId: subject,
        projectId: context.projectId,
        name,
        bytes: video.bytes,
        contentType: video.contentType,
      });
      if (!stored) return { ok: false, code: "media_not_configured", error: MEDIA_NOT_CONFIGURED };
      // Кредиты списываются после успешной загрузки: сбой генерации или хранилища не стоит
      // пользователю ничего. Ошибка записи не отменяет готовый ролик — только логируется.
      let charged = 0;
      try {
        charged = await chargeVideoCredits({
          userId: subject,
          plan,
          projectId: context.projectId,
          durationSeconds,
          ...(context.organizationId ? { organizationId: context.organizationId } : {}),
          ...(context.actorId ? { actorId: context.actorId } : {}),
        });
      } catch (error) {
        console.error("Не удалось списать кредиты за видео", error);
      }
      // В журнал — модель, ключ и размер. Ни ключа сервиса, ни адреса сервиса, ни самого описания.
      console.log("[video] " + video.model + " -> " + stored.key + " bytes=" + stored.bytes + " project=" + context.projectId + (body.show ? " chat=yes" : ""));
      return {
        ok: true,
        url: stored.publicUrl,
        key: stored.key,
        name,
        bytes: stored.bytes,
        contentType: video.contentType,
        model: video.model,
        durationSeconds,
        credits: charged,
        stored: "bucket",
        ...(body.show ? { shownInChat: true } : {}),
        hint:
          "Ролик загружен в бакет платформы; локального файла в проекте нет. Пропишите в коде этот абсолютный URL: " +
          stored.publicUrl +
          ". Не скачивайте его обратно в песочницу, не копируйте байты в public/ и не заменяйте заглушкой. " +
          "Ссылка постоянная, поэтому её можно хранить в данных и использовать в <video>, <source>, poster и метаданных." +
          (body.show
            ? " Ролик панель уже показала пользователю в чате — не вставляйте его в ответ разметкой, просто скажите одной фразой, что показано."
            : ""),
      };
    } catch (error) {
      if (error instanceof MediaError) {
        return {
          ok: false,
          code: error.code,
          error: error.message,
          hint: "Ролик не сохранён. Не подменяйте его локальным файлом или заглушкой: сообщите пользователю причину отказа хранилища.",
        };
      }
      return {
        ok: false,
        code: "failed",
        error: "Не удалось сгенерировать видео: " + (error instanceof Error ? error.message : String(error)),
        hint: "Проверьте описание и время выполнения; при повторном отказе скажите пользователю, что сервис видео не ответил, — не подменяйте результат заглушкой.",
      };
    } finally {
      slot.release();
    }
  },
});
