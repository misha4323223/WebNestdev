import { z } from "zod";
import { registerTool } from "../tool-registry.js";
import { HostingError } from "../hosting/types.js";
import {
  checkProjectDomain,
  connectProjectDomain,
  hostingSnapshot,
  publishProjectSite,
} from "../hosting/agent-actions.js";

/**
 * Инструменты публикации на платформе. Агент публикует сайт и подключает домен по просьбе
 * пользователя через ту же логику, что и панель: отдельного обходного пути нет.
 */

const NO_ARGUMENTS = { type: "object", additionalProperties: false, properties: {} } as const;

const HINTS: Record<string, string> = {
  HOSTING_DISABLED:
    "Публикация на платформе сейчас временно выключена администратором. Скажите пользователю, что сайт можно будет опубликовать позже.",
  PROJECT_REMOTE:
    "Проект сейчас недоступен для публикации с этого запуска. Не называйте пользователю технические причины (узлы, хранилище): попросите открыть проект заново или обратиться в поддержку.",
  HOSTING_SITE_LIMIT:
    "Лимит сайтов на тарифе исчерпан. Скажите пользователю, что нужно удалить старый сайт или перейти на тариф повыше.",
  FUNCTIONS_PLAN_REQUIRED:
    "В проекте есть serverless-функции, а на тарифе пользователя они недоступны. Скажите пользователю про тарифы «Плюс» и «Премиум» или уберите функции, если они не нужны.",
  BACKGROUND_JOBS_PLAN_REQUIRED:
    "В проекте есть фоновые задания, а они доступны только на «Премиум». Скажите пользователю или уберите фоновые задания.",
  FUNCTIONS_PLAN_LIMIT: "Функций в проекте больше, чем разрешает тариф. Сократите число функций и повторите публикацию.",
  FUNCTIONS_MANIFEST_REQUIRED:
    "В проекте найдены функции, но нет корректного nestdev.functions.json. Добавьте манифест или уберите каталог функций и повторите hosting.publish.",
  PROJECT_NOT_STATIC: "Проект нельзя опубликовать на платформе в таком виде. Исправьте проект по тексту ошибки и повторите hosting.publish.",
  SLUG_TAKEN:
    "Этот адрес сайта уже занят. Предложите пользователю другое имя сайта и повторите hosting.publish с новым slug; без slug платформа выдаст случайный адрес.",
  INVALID_SLUG:
    "Имя сайта должно состоять из латинских букв, цифр и дефиса, 3–63 символа, начинаться и заканчиваться буквой или цифрой. Переведите русское название в латиницу (например «кофейня» → kofeynya) и повторите hosting.publish.",
  SITE_BUSY: "Публикация или смена адреса уже идёт. Подождите и вызовите hosting.status, затем повторите.",
  SITE_SUSPENDED: "Сайт приостановлен администратором: публикация недоступна. Скажите пользователю обратиться в поддержку.",
  CUSTOM_DOMAINS_DISABLED:
    "Подключение своих доменов сейчас временно выключено. Сообщите пользователю; адрес платформы продолжает работать.",
  DOMAIN_PLAN_REQUIRED:
    "Свой домен доступен на тарифах «Плюс» и «Премиум». Скажите пользователю; сайт продолжает работать по адресу платформы.",
  DOMAIN_LIMIT: "На этом тарифе к сайту можно подключить только один свой домен. Удалите прежний домен в панели или перейдите на тариф повыше.",
  DOMAIN_TAKEN: "Этот домен уже подключён (возможно, к другому сайту). Уточните у пользователя другой домен или проверьте, куда он уже привязан.",
  DOMAIN_INVALID: "Домен указан неверно. Нужен только домен второго уровня без https://, порта и пути, например example.ru.",
  DOMAIN_NOT_READY: "Сайт ещё не опубликован. Сначала успешно опубликуйте его через hosting.publish, затем подключайте домен.",
  DOMAIN_NOT_FOUND: "Подключённый домен не найден. Вызовите hosting.status, чтобы увидеть список подключённых доменов, или hosting.domain.add, чтобы добавить домен.",
};

function failure(error: unknown) {
  if (error instanceof HostingError) {
    return {
      ok: false,
      code: error.code,
      error: error.message,
      ...(HINTS[error.code] ? { hint: HINTS[error.code] } : {}),
    };
  }
  throw error;
}

const publishSchema = z.object({
  slug: z.string().trim().min(1).max(120).optional(),
  waitSeconds: z.number().finite().min(0).max(180).optional(),
});

const domainAddSchema = z.object({
  hostname: z.string().trim().min(1).max(253),
  includeWww: z.boolean().optional(),
});

const domainCheckSchema = z.object({
  domainId: z.string().trim().min(1).max(120).optional(),
  hostname: z.string().trim().min(1).max(253).optional(),
  makeCanonical: z.boolean().optional(),
});

registerTool({
  name: "hosting.status",
  description:
    "Read the publication state of this project: hosting availability, whether the project can be published on the current plan, the site address (slug and public URL), the latest releases with status and error, connected custom domains and the custom-domain limit. " +
    "Read-only. Input: none. " +
    "Use it when the user asks whether the site is published or what its address is, before publishing if unsure, after hosting.publish returns a release that is still building, and after hosting.domain.check to see whether the HTTPS certificate is active. Do not guess the URL: take it only from this result or from hosting.publish.",
  parameters: NO_ARGUMENTS,
  execute: async (_input, context) => {
    try {
      return await hostingSnapshot({ projectId: context.projectId, userId: context.userId });
    } catch (error) {
      return failure(error);
    }
  },
});

registerTool({
  name: "hosting.publish",
  description:
    "Publish this project as a website on the NestDev platform, or roll out a new release of the already published site after code changes. The platform builds the release, serves it and audits the live site in the publication panel. " +
    "Call it only when the user explicitly asks to publish, republish, roll out / выкатить релиз, or to change the site name/address. A request to edit code does not publish by itself. " +
    "Input: {slug?: string, waitSeconds?: number}. slug is the site name from the user: Latin letters, digits and hyphen, 3–63 characters; if the user gave a Russian name, transliterate it to Latin (for example «кофейня» → kofeynya) and tell the user the resulting address. " +
    "With an existing site, a new slug renames the site address; without slug the address stays the same. " +
    "The tool waits for the build (up to waitSeconds, default 90, max 180) and returns live:true with url when the release is active, or building:true when the build is still going (then call hosting.status), or the build error and buildLogTail when it failed — read them, fix the project and call hosting.publish again; the previous release keeps working after a failed build. " +
    "This is for publishing on this platform only; deploy.* is for external clouds, servers and registrars. Never say the site is online unless the result says live:true or hosting.status shows the release ready and the site live.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      slug: {
        type: "string",
        description: "Имя сайта для адреса публикации: латинские буквы, цифры и дефис, 3–63 символа, например kofeynya. Русское название переведите в латиницу.",
      },
      waitSeconds: {
        type: "number",
        description: "Сколько секунд ждать окончания сборки: 0–180, по умолчанию 90. Если сборка не успела, результат вернёт building:true и дальше нужен hosting.status.",
      },
    },
  },
  execute: async (input, context) => {
    const parsed = publishSchema.safeParse(input ?? {});
    if (!parsed.success) return { ok: false, code: "INVALID_INPUT", error: "Некорректный ввод", hint: "Проверьте поля slug (строка) и waitSeconds (число 0–180)." };
    try {
      return await publishProjectSite({
        projectId: context.projectId,
        userId: context.userId,
        ...(parsed.data.slug ? { slug: parsed.data.slug } : {}),
        ...(parsed.data.waitSeconds !== undefined ? { waitMs: parsed.data.waitSeconds * 1000 } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
      });
    } catch (error) {
      return failure(error);
    }
  },
});

registerTool({
  name: "hosting.domain.add",
  description:
    "Connect the user's own domain to the published site on NestDev. Requires a published site (hosting.publish first) and a plan that allows custom domains. " +
    "Input: {hostname: string, includeWww?: boolean}. hostname is only the domain, for example example.ru (no https://, port or path); keep includeWww true unless the user asked for one exact hostname. " +
    "The result lists the exact DNS records to add at the user's registrar (records: type, name relative to the zone, fullName, value, purpose — TXT verification and A/CNAME traffic) and the target and IP. " +
    "Give the user these records exactly as returned and ask them to add them in the DNS panel; then call hosting.domain.check after the user confirms. The domain is not live until DNS is verified and the HTTPS certificate is active.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["hostname"],
    properties: {
      hostname: { type: "string", description: "Домен пользователя без https:// и пути, например example.ru." },
      includeWww: { type: "boolean", description: "Подключить пару домен и www (по умолчанию true)." },
    },
  },
  execute: async (input, context) => {
    const parsed = domainAddSchema.safeParse(input ?? {});
    if (!parsed.success) return { ok: false, code: "INVALID_INPUT", error: "Некорректный ввод", hint: "Передайте hostname (например example.ru) и при необходимости includeWww." };
    try {
      return await connectProjectDomain({
        projectId: context.projectId,
        userId: context.userId,
        hostname: parsed.data.hostname,
        ...(parsed.data.includeWww !== undefined ? { includeWww: parsed.data.includeWww } : {}),
      });
    } catch (error) {
      return failure(error);
    }
  },
});

registerTool({
  name: "hosting.domain.check",
  description:
    "Check DNS records of a custom domain connected with hosting.domain.add, confirm ownership, make the domain the canonical address and start the HTTPS certificate. " +
    "Input: {hostname?: string, domainId?: string, makeCanonical?: boolean}. Call it first when the user says the DNS records are added, and call it again about a minute later to confirm the certificate. " +
    "If the user has one custom domain, hostname and domainId may be omitted; with several domains pass the hostname or domainId from hosting.status. " +
    "The result has checks with the exact reason for each hostname (txt, traffic, caa): when a check fails, tell the user which record to fix and call again after they fix it — DNS may take hours to update. " +
    "When allAllowed is true, the domain is verified and the certificate is being issued (usually 1–2 minutes); say https works only when a later result shows domain status active and certificateStatus active.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      hostname: { type: "string", description: "Домен из подключённых, например example.ru или www.example.ru." },
      domainId: { type: "string", description: "Идентификатор домена из hosting.status, если доменов несколько." },
      makeCanonical: { type: "boolean", description: "Сделать домен основным адресом сайта (по умолчанию true)." },
    },
  },
  execute: async (input, context) => {
    const parsed = domainCheckSchema.safeParse(input ?? {});
    if (!parsed.success) return { ok: false, code: "INVALID_INPUT", error: "Некорректный ввод", hint: "Передайте hostname или domainId подключённого домена." };
    try {
      return await checkProjectDomain({
        projectId: context.projectId,
        userId: context.userId,
        ...(parsed.data.domainId ? { domainId: parsed.data.domainId } : {}),
        ...(parsed.data.hostname ? { hostname: parsed.data.hostname } : {}),
        ...(parsed.data.makeCanonical !== undefined ? { makeCanonical: parsed.data.makeCanonical } : {}),
      });
    } catch (error) {
      return failure(error);
    }
  },
});
