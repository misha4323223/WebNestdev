import { z } from "zod";
import { registerTool } from "../tool-registry.js";
import { connectorRefusal } from "../account/connector-access.js";
import { easNetworkHint, parseEasJson, runEas } from "../expo/expo-api.js";
import { prepare } from "./expo-tools.js";

/**
 * EAS Update — обновления по воздуху (OTA).
 *
 * Сборка `expo.build` выпускает новый бинарник и тратит кредиты EAS, а правка JS или ассетов
 * должна доехать до установленного приложения за минуту. Раньше у модели такого инструмента не
 * было, и на просьбу «отправь обновление» она честно отвечала, что OTA ей недоступна.
 *
 * Ограничения названы в ответах: по воздуху уезжает только JS-бандл и ассеты; новая нативная
 * зависимость или разрешение требуют новой сборки. Канал и runtimeVersion выбирает установленное
 * приложение, поэтому публикация в чужой канал не доедет ни до кого.
 */

const UPDATE_TIMEOUT_MS = 10 * 60_000;
const LIST_TIMEOUT_MS = 4 * 60_000;

const cwdSchema = z.string().trim().max(200).optional();
const channelSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "Имя канала содержит недопустимые символы");
const platformSchema = z.enum(["android", "ios", "all"]);
const messageSchema = z
  .string()
  .trim()
  .max(300)
  .regex(/^[^\u0000-\u001f\u007f]*$/, "Сообщение содержит управляющие символы")
  .optional();

/** Один POSIX-аргумент: сообщение не должно разбиться на слова или выйти из кавычек. */
function shellQuote(value: string) {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function tail(text: string, limit = 2500) {
  const value = text.trim();
  return value.length > limit ? value.slice(-limit) : value;
}

/** `eas update`: публикация текущего JS-бандла в канал. */
export function updateArgs(input: { channel: string; platform: "android" | "ios" | "all"; message?: string }) {
  const args = ["update", "--channel", input.channel, "--platform", input.platform, "--non-interactive", "--json"];
  if (input.message) args.push("--message", shellQuote(input.message));
  return args;
}

/** `eas update:list`: история опубликованных обновлений. */
export function listUpdatesArgs(input: { channel?: string; limit: number }) {
  const args = ["update:list", "--limit", String(input.limit), "--non-interactive", "--json"];
  if (input.channel) args.push("--channel", input.channel);
  return args;
}

/** `eas channel:list`: какие каналы есть и на какую ветку смотрит каждый. */
export function listChannelsArgs() {
  return ["channel:list", "--non-interactive", "--json"];
}

/** `eas update:rollback`: канал возвращается на предыдущее опубликованное обновление. */
export function rollbackArgs(input: { channel: string; platform?: "android" | "ios" | "all" }) {
  const args = ["update:rollback", "--channel", input.channel, "--non-interactive", "--json"];
  if (input.platform) args.push("--platform", input.platform);
  return args;
}

async function mobileRefusal(userId: string) {
  return connectorRefusal(userId, "service", "mobile");
}

/** Приложение должно быть связано с EAS и иметь eas.json — без этого публикации некуда идти. */
function requireLinked(project: { hasEasJson: boolean; projectId: string }) {
  if (!project.hasEasJson) throw new Error("В проекте нет eas.json: вызовите expo.setup и повторите обновление.");
  if (!project.projectId) throw new Error("В приложении нет expo.extra.eas.projectId: вызовите expo.setup и повторите обновление.");
}

function updateSummary(item: Record<string, unknown>) {
  return {
    id: typeof item.id === "string" ? item.id : null,
    group: typeof item.group === "string" ? item.group : null,
    platform: typeof item.platform === "string" ? item.platform : null,
    branch: typeof item.branch === "string" ? item.branch : null,
    message: typeof item.message === "string" ? item.message : null,
    runtimeVersion: typeof item.runtimeVersion === "string" ? item.runtimeVersion : null,
    createdAt: typeof item.createdAt === "string" ? item.createdAt : null,
    isRollBackToEmbedded: item.isRollBackToEmbedded === true,
  };
}

function updateList(value: unknown) {
  const items = Array.isArray(value)
    ? value
    : value && typeof value === "object" && Array.isArray((value as { updates?: unknown }).updates)
      ? ((value as { updates: unknown[] }).updates)
      : [];
  return items
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
    .map(updateSummary);
}

const OTA_NOTE =
  "По воздуху уезжает только JavaScript-бандл и ассеты: установленное приложение получит изменение при следующем запуске. " +
  "Новая нативная зависимость, разрешение, иконка или версия приложения по-прежнему требуют expo.build и новой установки.";

registerTool({
  name: "expo.update",
  description:
    "Publish an over-the-air (OTA) update with EAS Update: it sends the current JavaScript bundle and assets to a channel, so an already installed app gets the change without a new build. " +
    "This is the tool for a JS, style, text or asset change in a mobile app; an Expo build is not needed for it. " +
    "Requires an Expo token (integration card or EXPO_TOKEN in project secrets) and an EAS-linked project with eas.json. " +
    "Input: {channel: channel name that the installed build listens to, platform:'android'|'ios'|'all', message?: short description, cwd?: project subdirectory}. " +
    "The channel must match eas.json build profile `channel` and the app's expo.updates configuration; publishing into another channel reaches nobody. " +
    "A native change (a new native module, permission, icon or app version) still needs expo.build — say that instead of trying to send it OTA. " +
    "After publishing, use expo.updates to confirm what the channel now serves.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["channel"],
    properties: {
      channel: { type: "string", description: "Канал EAS Update, который слушает установленное приложение." },
      platform: { type: "string", enum: ["android", "ios", "all"], description: "Платформа обновления; по умолчанию all." },
      message: { type: "string", description: "Короткое описание обновления, видно в EAS." },
      cwd: { type: "string", description: "Каталог Expo-приложения внутри проекта." },
    },
  },
  execute: async (input, context) => {
    const parsed = z.object({
      channel: channelSchema,
      platform: platformSchema.optional(),
      message: messageSchema,
      cwd: cwdSchema,
    }).parse(input ?? {});
    const refusal = await mobileRefusal(context.userId);
    if (refusal) return { ok: false, restricted: true, code: refusal.code, error: refusal.error };
    const { credential, sandbox, directory, project, cwd: appCwd } = await prepare(context.projectId, context.userId, parsed.cwd ?? "");
    requireLinked(project);
    const platform = parsed.platform ?? "all";
    const result = await runEas(
      sandbox,
      directory,
      credential.token,
      updateArgs({ channel: parsed.channel, platform, message: parsed.message }),
      {},
      UPDATE_TIMEOUT_MS,
    );
    if (!result.ok) {
      throw new Error(
        "EAS Update не опубликовал обновление: " + tail(result.stderr || result.stdout) + easNetworkHint(result.stderr || result.stdout),
      );
    }
    let raw: unknown = null;
    try {
      raw = parseEasJson(result.stdout);
    } catch {
      raw = null;
    }
    const updates = updateList(raw);
    return {
      ok: true,
      published: true,
      channel: parsed.channel,
      platform,
      project: { id: project.projectId, cwd: appCwd || ".", slug: project.slug || null },
      updates,
      updateId: updates[0]?.id ?? null,
      group: updates[0]?.group ?? null,
      note:
        "Обновление опубликовано в канал «" + parsed.channel + "». " +
        OTA_NOTE +
        " Проверить канал: expo.updates {channel:'" + parsed.channel + "'}.",
    };
  },
});

registerTool({
  name: "expo.updates",
  description:
    "Read what EAS Update has for this project: the channels (`eas channel:list`) and, with a channel, the published updates (`eas update:list`). " +
    "It changes nothing and is safe to call before expo.update or when the user asks what is live. " +
    "Input: {channel?: channel name, limit?: how many updates to return (1–20, default 5), cwd?: project subdirectory}. " +
    "Use it to learn the exact channel name instead of guessing: a channel that no build listens to publishes to nobody.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      channel: { type: "string", description: "Канал EAS Update; без него возвращаются только каналы." },
      limit: { type: "number", description: "Сколько обновлений вернуть, 1–20; по умолчанию 5." },
      cwd: { type: "string", description: "Каталог Expo-приложения внутри проекта." },
    },
  },
  execute: async (input, context) => {
    const parsed = z.object({
      channel: channelSchema.optional(),
      limit: z.number().int().min(1).max(20).optional(),
      cwd: cwdSchema,
    }).parse(input ?? {});
    const refusal = await mobileRefusal(context.userId);
    if (refusal) return { ok: false, restricted: true, code: refusal.code, error: refusal.error };
    const { credential, sandbox, directory, project, cwd: appCwd } = await prepare(context.projectId, context.userId, parsed.cwd ?? "");
    requireLinked(project);

    // Каналы и история — два независимых ответа: сломанный список обновлений не должен скрывать
    // сами каналы, по которым модель выбирает, куда публиковать.
    const channelsResult = await runEas(sandbox, directory, credential.token, listChannelsArgs(), {}, LIST_TIMEOUT_MS);
    let channels: unknown = null;
    let channelsError: string | null = null;
    if (channelsResult.ok) {
      try {
        channels = parseEasJson(channelsResult.stdout);
      } catch (error) {
        channelsError = error instanceof Error ? error.message : String(error);
      }
    } else {
      channelsError = tail(channelsResult.stderr || channelsResult.stdout);
    }

    const limit = parsed.limit ?? 5;
    const updatesResult = parsed.channel
      ? await runEas(sandbox, directory, credential.token, listUpdatesArgs({ channel: parsed.channel, limit }), {}, LIST_TIMEOUT_MS)
      : null;
    let updates: ReturnType<typeof updateList> = [];
    let updatesError: string | null = null;
    if (updatesResult) {
      if (updatesResult.ok) {
        try {
          updates = updateList(parseEasJson(updatesResult.stdout));
        } catch (error) {
          updatesError = error instanceof Error ? error.message : String(error);
        }
      } else {
        updatesError = tail(updatesResult.stderr || updatesResult.stdout);
      }
    }

    if (channelsError && updatesError) {
      throw new Error("Не удалось прочитать EAS Update: " + channelsError + easNetworkHint(channelsError));
    }
    return {
      ok: true,
      project: { id: project.projectId, cwd: appCwd || ".", slug: project.slug || null },
      channels,
      channelsError,
      channel: parsed.channel ?? null,
      updates,
      updatesError,
      note: parsed.channel
        ? updates.length
          ? "Это последние обновления канала «" + parsed.channel + "»."
          : "В канале «" + parsed.channel + "» пока нет обновлений."
        : "Каналы прочитаны. Передайте channel, чтобы увидеть опубликованные обновления.",
    };
  },
});

registerTool({
  name: "expo.update.rollback",
  description:
    "Return an EAS Update channel to its previous published update (`eas update:rollback --channel`), for a bad OTA release. " +
    "This changes what installed apps receive on their next launch, so call it only when the user asks to roll back. " +
    "Input: {channel: channel name, platform?: 'android'|'ios'|'all'}. " +
    "It does not rebuild anything: use expo.updates afterwards to confirm the channel content.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["channel"],
    properties: {
      channel: { type: "string", description: "Канал EAS Update, который нужно вернуть назад." },
      platform: { type: "string", enum: ["android", "ios", "all"], description: "Платформа; без неё откат по всем платформам." },
    },
  },
  execute: async (input, context) => {
    const parsed = z.object({
      channel: channelSchema,
      platform: platformSchema.optional(),
      cwd: cwdSchema,
    }).parse(input ?? {});
    const refusal = await mobileRefusal(context.userId);
    if (refusal) return { ok: false, restricted: true, code: refusal.code, error: refusal.error };
    const { credential, sandbox, directory, project } = await prepare(context.projectId, context.userId, parsed.cwd ?? "");
    requireLinked(project);
    const result = await runEas(
      sandbox,
      directory,
      credential.token,
      rollbackArgs({ channel: parsed.channel, platform: parsed.platform }),
      {},
      UPDATE_TIMEOUT_MS,
    );
    if (!result.ok) {
      throw new Error(
        "EAS Update не выполнил откат: " + tail(result.stderr || result.stdout) + easNetworkHint(result.stderr || result.stdout),
      );
    }
    let raw: unknown = null;
    try {
      raw = parseEasJson(result.stdout);
    } catch {
      raw = null;
    }
    const updates = updateList(raw);
    return {
      ok: true,
      rolledBack: true,
      channel: parsed.channel,
      platform: parsed.platform ?? "all",
      updates,
      note:
        "Канал «" + parsed.channel + "» возвращён на предыдущее обновление. " +
        "Установленные приложения получат его при следующем запуске. Проверка: expo.updates {channel:'" + parsed.channel + "'}.",
    };
  },
});
