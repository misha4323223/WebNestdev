import { z } from "zod";
import { getPlatformEnv, savePlatformEnv } from "../platform/platform-env.js";
import type { ShowcaseEntryStatus, ShowcaseModerationMode } from "./types.js";

/**
 * Настройка модерации витрины: `post` (по умолчанию) — карточка появляется сразу, а
 * модератор может её скрыть; `pre` — карточка ждёт одобрения и на витрину не попадает.
 *
 * Значение хранится в шифрованном хранилище платформы (`SHOWCASE_SETTINGS`) и меняется из
 * внешней админки через `/api/admin/showcase/settings`. Пока ничего не сохранено, работает
 * `post`, так что выключение настройки не меняет поведение витрины.
 */
export const SHOWCASE_SETTINGS_ENV = "SHOWCASE_SETTINGS";

export type ShowcaseSettings = { mode: ShowcaseModerationMode };

export const showcaseSettingsSchema = z.object({
  mode: z.enum(["post", "pre"], { message: "Режим: post или pre" }),
}).strict();

export function getShowcaseSettings(): ShowcaseSettings {
  const raw = (getPlatformEnv(SHOWCASE_SETTINGS_ENV) ?? "").trim();
  if (!raw) return { mode: "post" };
  try {
    const parsed = JSON.parse(raw) as { mode?: unknown };
    return { mode: parsed?.mode === "pre" ? "pre" : "post" };
  } catch {
    // Опечатка в сохранённом JSON не должна ломать включение показа: работает постмодерация.
    return { mode: "post" };
  }
}

/** Статус, который получает новая карточка при включении показа владельцем. */
export function newShowcaseEntryStatus(): ShowcaseEntryStatus {
  return getShowcaseSettings().mode === "pre" ? "pending" : "approved";
}

export async function saveShowcaseSettings(settings: ShowcaseSettings): Promise<void> {
  const result = await savePlatformEnv({
    [SHOWCASE_SETTINGS_ENV]: JSON.stringify({ mode: settings.mode }),
  });
  const skipped = result.skipped.find(item => item.name === SHOWCASE_SETTINGS_ENV);
  if (skipped) throw new Error(skipped.message);
}
